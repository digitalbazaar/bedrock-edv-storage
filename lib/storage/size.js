/*!
 * Copyright (c) 2026 Digital Bazaar, Inc.
 */
import {ObjectId, serialize} from 'bson';
import {util} from '@bedrock/core';

/**
 * Gets the size, in bytes, of a record to be inserted.
 *
 * @param {object} options - The options to use.
 * @param {object} options.record - The record to insert.
 *
 * @returns {number} The BSON size including the record ID.
 */
export function getInsertSize({record}) {
  // include the ObjectId that MongoDB adds on insert
  return getSize({record: {_id: new ObjectId(), ...record}});
}

/**
 * Gets the size, in bytes, of a BSON record.
 *
 * @param {object} options - The options to use.
 * @param {object} options.record - The record to measure.
 *
 * @returns {number} The BSON size in bytes.
 */
export function getSize({record}) {
  return serialize(record, {ignoreUndefined: false}).length;
}

// If a new record would not fit, only replace a record that will not grow.
export async function writeWithStorageGuard({
  collection, query, update, record, fields, oldFields, storageGuard,
  checkModified = false
}) {
  const insertSize = getInsertSize({record});
  const newSize = getSize({record: fields});
  const allowGrowth = await storageGuard({storage: insertSize});
  const oldSize = {$bsonSize: oldFields};
  const upsert = allowGrowth !== false;
  if(!upsert) {
    query.$expr = {$gte: [oldSize, newSize]};
  }
  const projection = {_id: 0, size: oldSize};
  if(checkModified) {
    // When the timestamp itself changed, the write already changed the record.
    // Only return a chunk for comparison when both timestamps are identical.
    projection.chunk = {$cond: [
      {$eq: ['$meta.updated', fields.updated]}, '$chunk', '$$REMOVE'
    ]};
  }
  let previous;
  try {
    previous = await collection.findOneAndUpdate(query, update, {
      upsert, projection, returnDocument: 'before',
      includeResultMetadata: false,
      promoteValues: false, bsonRegExp: true
    });
  } catch(e) {
    // The driver also applies BSON type preservation to the error response.
    if(e.code && typeof e.code.valueOf() === 'number') {
      e.code = e.code.valueOf();
    }
    throw e;
  }
  if(!previous && !upsert) {
    throw new util.BedrockError('Permission denied.', 'NotAllowedError', {
      httpStatusCode: 403, public: true
    });
  }
  const storage = previous ?
    newSize - _getPreviousSize({previous, oldFields}) : insertSize;
  let modified = !!previous;
  const sameTimestamp = !previous?.meta ||
    Number(previous.meta.updated) === fields.updated;
  if(previous?.chunk && storage === 0 && sameTimestamp) {
    // retain BSON numeric types when comparing the chunk values
    const before = serialize(previous.chunk, {ignoreUndefined: false});
    const after = serialize(fields.chunk, {ignoreUndefined: false});
    modified = !before.equals(after);
  }
  return {modified, upserted: !previous, success: true, storage};
}

function _getPreviousSize({previous, oldFields}) {
  if(previous.size) {
    return Number(previous.size);
  }
  // MongoDB can return the full pre-image when replaying a retryable write.
  const record = {};
  for(const [name, field] of Object.entries(oldFields)) {
    const path = field.slice(1).split('.');
    const value = path.reduce((object, key) => object?.[key], previous);
    if(typeof value !== 'undefined') {
      record[name] = value;
    }
  }
  return getSize({record});
}

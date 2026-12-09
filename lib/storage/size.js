/*!
 * Copyright (c) 2026 Digital Bazaar, Inc.
 */
import {ObjectId, serialize} from 'bson';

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

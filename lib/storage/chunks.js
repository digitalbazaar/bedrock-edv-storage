/*!
 * Copyright (c) 2018-2026 Digital Bazaar, Inc.
 */
import * as bedrock from '@bedrock/core';
import * as database from '@bedrock/mongodb';
import * as docs from './docs.js';
import {assert128BitId, decodeLocalId, parseLocalId} from '../helpers.js';
import assert from 'assert-plus';
import {writeWithStorageGuard} from './size.js';

const {util: {BedrockError}} = bedrock;

const COLLECTION_NAME = 'edv-storage-chunk';

bedrock.events.on('bedrock-mongodb.ready', async () => {
  await database.openCollections([COLLECTION_NAME]);

  await database.createIndexes([{
    // cover document queries by EDV ID + document ID + chunk.index
    collection: COLLECTION_NAME,
    fields: {localEdvId: 1, docId: 1, 'chunk.index': 1},
    options: {unique: true}
  }]);
});

/**
 * An object containing information on the query plan.
 *
 * @typedef {object} ExplainObject
 */

/**
 * Updates (replaces) an EDV document chunk. If the document chunk does not
 * exist, it will be inserted.
 *
 * @param {object} options - The options to use.
 * @param {string} options.edvId - The ID of the EDV the document chunk is in.
 * @param {string} options.docId - The ID of the document the chunk is
 *   associated with.
 * @param {object} options.chunk - The chunk to store.
 * @param {Function} [options.storageGuard] - An optional function to call
 *   with `{storage}`, the size of a new record in bytes. Return false to
 *   allow only a replacement that does not grow. Throw or reject to prevent
 *   the write. Keep the write inputs unchanged until the operation completes.
 *   When returning details, a guarded write includes the actual change in
 *   bytes as `storage`.
 * @param {boolean} [options.returnDetails=false] - True to return details,
 *   false not to.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | boolean | ExplainObject>} Resolves with details
 *   if `returnDetails=true`, otherwise `true` on update success or an
 *   ExplainObject if `explain=true`.
 */
export async function update({
  edvId, docId, chunk, storageGuard, returnDetails = false, explain = false
} = {}) {
  assert.optionalFunc(storageGuard, 'storageGuard');
  assert.bool(returnDetails, 'returnDetails');
  const {query, record} = await _buildUpdate({edvId, docId, chunk});
  if(explain) {
    // 'find().limit(1)' is used here because 'updateOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const collection = database.collections[COLLECTION_NAME];
    const cursor = await collection.find(query).limit(1);
    return cursor.explain('executionStats');
  }
  return _update({query, record, returnDetails, storageGuard});
}

async function _buildUpdate({edvId, docId, chunk}) {
  assert.string(edvId, 'edvId');
  assert.string(docId, 'docId');
  assert128BitId(docId);
  assert.object(chunk, 'chunk');
  assert.number(chunk.index, 'chunk.index');
  assert.number(chunk.offset, 'chunk.offset');
  assert.number(chunk.sequence, 'chunk.sequence');
  assert.object(chunk.jwe, 'chunk.jwe');

  if(!(chunk.index >= 0 && Number.isSafeInteger(chunk.index))) {
    throw new TypeError('"chunk.index" must be a non-negative integer.');
  }
  if(!(chunk.offset >= 0 && Number.isSafeInteger(chunk.offset))) {
    throw new TypeError('"chunk.offset" must be a non-negative integer.');
  }
  if(!(chunk.sequence >= 0 && Number.isSafeInteger(chunk.sequence))) {
    throw new TypeError('"chunk.sequence" must be a non-negative integer.');
  }

  // TODO: implement garbage collector worker that removes chunks with stale
  // sequences (e.g., can happen because uploads failed or because associated
  // data shrunk in size, i.e., fewer chunks)

  // ensure `chunk.sequence` is proper (on par with associated doc)
  // TODO: optimize retrieval of only sequence number
  const {doc} = await docs.get({edvId, id: docId});
  if(chunk.sequence !== doc.sequence) {
    throw new BedrockError(
      'Could not update document chunk. Sequence does not match ' +
      'associated document.', 'InvalidStateError', {
        httpStatusCode: 409,
        public: true,
        expected: doc.sequence,
        actual: chunk.sequence
      });
  }

  const now = Date.now();
  const meta = {created: now, updated: now};
  const {localId: localEdvId} = parseLocalId({id: edvId});
  const record = {
    localEdvId,
    docId: decodeLocalId({localId: docId}),
    meta,
    chunk
  };

  const query = {
    localEdvId,
    docId: record.docId,
    'chunk.index': chunk.index
  };

  return {query, record};
}

async function _update({
  query, record, returnDetails, storageGuard
}) {
  const collection = database.collections[COLLECTION_NAME];
  const {chunk, localEdvId, docId, meta: {created, updated}} = record;
  try {
    const update = {
      $set: {chunk, 'meta.updated': updated},
      $setOnInsert: {
        localEdvId,
        docId,
        'meta.created': created
      }
    };
    if(storageGuard) {
      // a newer chunk may have been written while checking storage
      query['chunk.sequence'] = {$lte: chunk.sequence};
      const result = await writeWithStorageGuard({
        collection, query, update, record, storageGuard,
        fields: {chunk, updated},
        oldFields: {chunk: '$chunk', updated: '$meta.updated'},
        checkModified: true
      });
      return returnDetails ? result : true;
    }
    const updateResult = await collection.updateOne(
      query, update, {upsert: true});

    const result = {
      modified: updateResult.modifiedCount > 0,
      upserted: updateResult.upsertedCount > 0,
      success: true
    };

    if(returnDetails) {
      return result;
    }

    return true;
  } catch(e) {
    if(!database.isDuplicateError(e)) {
      throw e;
    }
    throw _duplicateChunkError(e);
  }
}

function _duplicateChunkError(cause) {
  return new BedrockError('Duplicate document chunk.', 'DuplicateError', {
    public: true,
    httpStatusCode: 409
  }, cause);
}

/**
 * Gets an EDV document chunk.
 *
 * @param {object} options - The options to use.
 * @param {string} options.edvId - The ID of the EDV that the document is in.
 * @param {string} options.docId - The ID of the document the chunk is
 *   associated with.
 * @param {number} options.chunkIndex - The index of the chunk.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | ExplainObject>} Resolves with the record that
 *   matches the query or an ExplainObject if `explain=true`.
 */
export async function get({edvId, docId, chunkIndex, explain = false} = {}) {
  assert.string(edvId, 'edvId');
  assert.string(docId, 'docId');
  assert128BitId(docId);
  assert.number(chunkIndex, 'chunkIndex');
  if(!(chunkIndex >= 0 && Number.isSafeInteger(chunkIndex))) {
    throw new TypeError('"chunk.index" must be a non-negative integer.');
  }

  const {localId: localEdvId} = parseLocalId({id: edvId});
  const collection = database.collections[COLLECTION_NAME];
  const query = {
    localEdvId,
    docId: decodeLocalId({localId: docId}),
    'chunk.index': chunkIndex
  };
  const projection = {_id: 0, chunk: 1, meta: 1};

  if(explain) {
    // 'find().limit(1)' is used here because 'findOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query, {projection}).limit(1);
    return cursor.explain('executionStats');
  }

  const record = await collection.findOne(query, {projection});
  if(!record) {
    throw new BedrockError(
      'Document chunk not found.',
      'NotFoundError', {
        edv: edvId, doc: docId, chunkIndex,
        httpStatusCode: 404, public: true
      });
  }

  return record;
}

/**
 * Returns whether an EDV chunk exists.
 *
 * @param {object} options - The options to use.
 * @param {string} options.edvId - The ID of the EDV that the document is in.
 * @param {string} options.docId - The ID of the document the chunk is
 *   associated with.
 * @param {number} options.chunkIndex - The index of the chunk.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | ExplainObject>} Resolves with the record that
 *   matches the query or an ExplainObject if `explain=true`.
 */
export async function exists({edvId, docId, chunkIndex, explain = false} = {}) {
  assert.string(edvId, 'edvId');
  assert.string(docId, 'docId');
  assert128BitId(docId);
  assert.number(chunkIndex, 'chunkIndex');
  if(!(chunkIndex >= 0 && Number.isSafeInteger(chunkIndex))) {
    throw new TypeError('"chunk.index" must be a non-negative integer.');
  }

  const {localId: localEdvId} = parseLocalId({id: edvId});
  const collection = database.collections[COLLECTION_NAME];
  const query = {
    localEdvId,
    docId: decodeLocalId({localId: docId}),
    'chunk.index': chunkIndex
  };
  const projection = {_id: 1};

  if(explain) {
    // 'find().limit(1)' is used here because 'findOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query, {projection}).limit(1);
    return cursor.explain('executionStats');
  }

  const record = await collection.findOne(query, {projection});
  return !!record;
}

/**
 * Removes an EDV document chunk.
 *
 * @param {object} options - The options to use.
 * @param {string} options.edvId - The ID of the EDV the document is in.
 * @param {string} options.docId - The ID of the document the chunk is
 *   associated with.
 * @param {number} options.chunkIndex - The index of the chunk to remove.
 * @param {boolean} [options.returnDetails=false] - True to return details,
 *   false not to.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | boolean | ExplainObject>} Resolves with details
 *   if `returnDetails=true`, otherwise `true` if a chunk was removed and
 *   `false` if not, or an ExplainObject if `explain=true`. The details include
 *   `removed` and `storage`, the change in bytes.
 */
export async function remove({
  edvId, docId, chunkIndex, returnDetails = false, explain = false
} = {}) {
  assert.string(edvId, 'edvId');
  assert.string(docId, 'docId');
  assert128BitId(docId);
  assert.number(chunkIndex, 'chunkIndex');
  if(!(chunkIndex >= 0 && Number.isSafeInteger(chunkIndex))) {
    throw new TypeError('"chunk.index" must be a non-negative integer.');
  }

  const {localId: localEdvId} = parseLocalId({id: edvId});
  const collection = database.collections[COLLECTION_NAME];
  const query = {
    localEdvId,
    docId: decodeLocalId({localId: docId}),
    'chunk.index': chunkIndex
  };

  if(explain) {
    // 'find().limit(1)' is used here because 'deleteOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query).limit(1);
    return cursor.explain('executionStats');
  }

  if(returnDetails) {
    const record = await collection.findOneAndDelete(
      query, {projection: {_id: 0, size: {$bsonSize: '$$ROOT'}}});
    return {removed: !!record, storage: record ? -record.size : 0};
  }

  const result = await collection.deleteOne(query);
  return result.deletedCount !== 0;
}

/**
 * Gets the total size, in bytes, for chunks in a given EDV.
 *
 * @param {object} options - The options to use.
 * @param {string} options.edvId - The ID of the EDV.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | ExplainObject>} Resolves with the total size
 *   information for records that matched the query or returns an ExplainObject
 *   if `explain=true`.
 */
export async function getTotalSize({edvId, explain = false} = {}) {
  const {localId: localEdvId} = parseLocalId({id: edvId});
  const collection = database.collections[COLLECTION_NAME];

  const cursor = collection.aggregate([{
    $match: {localEdvId}
  }, {
    $group: {
      _id: null,
      size: {
        // sum the entire document
        $sum: {$bsonSize: '$$ROOT'}
      }
    }
  }]);

  if(explain) {
    return cursor.explain('executionStats');
  }

  const [{size = 0} = {}] = await cursor.toArray();
  return {size};
}

/*!
 * Copyright (c) 2018-2026 Digital Bazaar, Inc.
 */
import * as brEdvStorage from '@bedrock/edv-storage';
import * as helpers from './helpers.js';
import {driver as _didKeyDriver} from '@digitalbazaar/did-method-key';
import {config} from '@bedrock/core';
import {mockData} from './mock.data.js';

let kid;
let keyAgreementKey;

const didKeyDriver = _didKeyDriver();

const chunkSize = 1048576;

const mockEdvId = `${config.server.baseUri}/edvs/z19xXoFRcobgskDQ6ywrRaa17`;
const {localId: localMockEdvId} = helpers.parseLocalId({id: mockEdvId});

describe('chunks API', () => {
  before(async () => {
    await helpers.prepareDatabase();
    const {methodFor} = await didKeyDriver.generate();
    keyAgreementKey = methodFor({purpose: 'keyAgreement'});
    kid = keyAgreementKey.id;
  });
  before(async () => {
    const edvConfig = {...mockData.config};
    edvConfig.id = mockEdvId;
    await brEdvStorage.edvs.insert({config: edvConfig});
  });

  beforeEach(async () => {
    await helpers.prepareDatabase();
  });

  it('should insert a new chunk', async () => {
    const {doc1} = mockData;
    const doc = {...doc1};
    doc.jwe.recipients[0].header.kid = kid;
    const docInsertResult = await brEdvStorage.docs.insert({
      edvId: mockEdvId,
      doc
    });
    should.exist(docInsertResult);
    docInsertResult.localEdvId.should.deep.equal(localMockEdvId);
    docInsertResult.doc.should.eql(doc);
    const {doc: {jwe}} = docInsertResult;

    const data = helpers.getRandomUint8();
    const reader = await helpers.createEncryptStream(
      {recipients: jwe.recipients, chunkSize, data});
    // continually read from encrypt stream and upload result
    let value;
    let done;
    let chunks = 0;
    let error;
    let result;
    while(!done) {
      // read next encrypted chunk
      ({value, done} = await reader.read());
      if(!value) {
        break;
      }

      // create chunk
      chunks++;
      const chunk = {
        sequence: doc.sequence,
        ...value
      };
      try {
        result = await brEdvStorage.chunks.update(
          {edvId: mockEdvId, docId: doc.id, chunk});
      } catch(e) {
        error = e;
        done = true;
      }
    }
    chunks.should.equal(1);
    should.not.exist(error);
    should.exist(result);
    result.should.be.a('boolean');
    result.should.equal(true);
  });
  it('should insert multiple chunks', async () => {
    const {doc1} = mockData;
    const doc = {...doc1};
    doc.jwe.recipients[0].header.kid = kid;
    const docInsertResult = await brEdvStorage.docs.insert({
      edvId: mockEdvId,
      doc
    });
    should.exist(docInsertResult);
    docInsertResult.localEdvId.should.deep.equal(localMockEdvId);
    docInsertResult.doc.should.eql(doc);
    const {doc: {jwe}} = docInsertResult;

    const data = helpers.getRandomUint8();
    const reader = await helpers.createEncryptStream(
      {recipients: jwe.recipients, chunkSize: 5, data});

    // continually read from encrypt stream and upload result
    let value;
    let done;
    let chunks = 0;
    let error;
    let result;
    while(!done) {
      // read next encrypted chunk
      ({value, done} = await reader.read());
      if(!value) {
        break;
      }

      // create chunk
      chunks++;
      const chunk = {
        sequence: doc.sequence,
        ...value
      };
      try {
        result = await brEdvStorage.chunks.update(
          {edvId: mockEdvId, docId: doc.id, chunk});
      } catch(e) {
        error = e;
        done = true;
      }
    }
    chunks.should.equal(10);
    should.not.exist(error);
    should.exist(result);
    result.should.be.a('boolean');
    result.should.equal(true);
    // FIXME decrypt and check chunks here
  });

  it('should get a chunk', async () => {
    const {doc1} = mockData;
    const doc = {...doc1};
    doc.jwe.recipients[0].header.kid = kid;
    const docInsertResult = await brEdvStorage.docs.insert({
      edvId: mockEdvId,
      doc
    });
    should.exist(docInsertResult);
    docInsertResult.localEdvId.should.deep.equal(localMockEdvId);
    docInsertResult.doc.should.eql(doc);
    const {doc: {jwe}} = docInsertResult;

    const data = helpers.getRandomUint8();
    const reader = await helpers.createEncryptStream(
      {recipients: jwe.recipients, chunkSize, data});

    // continually read from encrypt stream and upload result
    let value;
    let done;
    let chunks = 0;
    let result;
    let error;
    while(!done) {
      // read next encrypted chunk
      ({value, done} = await reader.read());
      if(!value) {
        break;
      }

      // create chunk
      chunks++;
      const chunk = {
        sequence: doc.sequence,
        ...value
      };
      try {
        result = await brEdvStorage.chunks.update(
          {edvId: mockEdvId, docId: doc.id, chunk});
      } catch(e) {
        error = e;
        done = true;
      }
    }
    chunks.should.equal(1);
    should.not.exist(error);
    should.exist(result);
    result.should.be.a('boolean');
    result.should.equal(true);
    const {chunk} = await brEdvStorage.chunks.get(
      {edvId: mockEdvId, docId: doc.id, chunkIndex: 0});
    should.exist(chunk);
    chunk.should.be.an('object');
    chunk.should.have.all.keys(['sequence', 'index', 'offset', 'jwe']);
    chunk.sequence.should.be.a('number');
    chunk.sequence.should.equal(0);
    chunk.index.should.be.a('number');
    chunk.index.should.equal(0);
    chunk.offset.should.be.a('number');
    chunk.offset.should.equal(50);
    chunk.jwe.should.be.an('object');
    const decryptResult = await helpers.decryptStream(
      {chunks: [chunk], keyAgreementKey});
    should.exist(decryptResult);
    decryptResult.should.be.an('Uint8Array');
    decryptResult.should.eql(data);
  });
  it('should remove a chunk', async () => {
    const {doc1} = mockData;
    const doc = {...doc1};
    doc.jwe.recipients[0].header.kid = kid;
    const docInsertResult = await brEdvStorage.docs.insert({
      edvId: mockEdvId,
      doc
    });
    should.exist(docInsertResult);
    docInsertResult.localEdvId.should.deep.equal(localMockEdvId);
    docInsertResult.doc.should.eql(doc);
    const {doc: {jwe}} = docInsertResult;

    const data = helpers.getRandomUint8();
    const reader = await helpers.createEncryptStream(
      {recipients: jwe.recipients, chunkSize, data});

    // continually read from encrypt stream and upload result
    let value;
    let done;
    let chunks = 0;
    let result;
    let error;
    while(!done) {
      // read next encrypted chunk
      ({value, done} = await reader.read());
      if(!value) {
        break;
      }

      // create chunk
      chunks++;
      const chunk = {
        sequence: doc.sequence,
        ...value
      };
      try {
        result = await brEdvStorage.chunks.update(
          {edvId: mockEdvId, docId: doc.id, chunk});
      } catch(e) {
        error = e;
        done = true;
      }
    }
    chunks.should.equal(1);
    should.not.exist(error);
    should.exist(result);
    result.should.be.a('boolean');
    result.should.equal(true);
    result = undefined;
    try {
      result = await brEdvStorage.chunks.remove(
        {edvId: mockEdvId, docId: doc.id, chunkIndex: 0});
    } catch(e) {
      error = e;
    }
    should.not.exist(error);
    should.exist(result);
    result.should.be.a('boolean');
    result.should.equal(true);
    result = undefined;
    try {
      result = await brEdvStorage.chunks.get(
        {edvId: mockEdvId, docId: doc.id, chunkIndex: 0});
    } catch(e) {
      error = e;
    }
    should.exist(error);
    error.should.have.property('name');
    error.name.should.equal('NotFoundError');
    should.not.exist(result);
  });
  it('should report the change in stored bytes for a chunk', async () => {
    const doc = structuredClone(mockData.doc1);
    await brEdvStorage.docs.insert({edvId: mockEdvId, doc});
    const options = {edvId: mockEdvId, docId: doc.id};
    const chunk = {index: 0, offset: 0, sequence: doc.sequence, jwe: doc.jwe};
    let storage;
    const storageGuard = ({storage: change}) => {
      storage = change;
    };
    await brEdvStorage.chunks.update({...options, chunk, storageGuard});
    const first = await brEdvStorage.chunks.getTotalSize(options);
    storage.should.equal(first.size);

    chunk.jwe.ciphertext += 'aaaa';
    await brEdvStorage.chunks.update({...options, chunk, storageGuard});
    const second = await brEdvStorage.chunks.getTotalSize(options);
    storage.should.equal(second.size - first.size);
    storage.should.equal(4);

    // the driver stores negative zero as a BSON double
    chunk.offset = -0;
    await brEdvStorage.chunks.update({...options, chunk, storageGuard});
    const third = await brEdvStorage.chunks.getTotalSize(options);
    storage.should.equal(third.size - second.size);
    storage.should.equal(4);

    const removed = await brEdvStorage.chunks.remove({
      ...options, chunkIndex: 0, returnDetails: true
    });
    removed.removed.should.equal(true);
    removed.storage.should.equal(-third.size);
    const repeated = await brEdvStorage.chunks.remove({
      ...options, chunkIndex: 0, returnDetails: true
    });
    repeated.removed.should.equal(false);
    repeated.storage.should.equal(0);
  });

  it('should fail to replace a chunk when the storage guard rejects',
    async () => {
      const doc = structuredClone(mockData.doc1);
      await brEdvStorage.docs.insert({edvId: mockEdvId, doc});
      const options = {edvId: mockEdvId, docId: doc.id};
      const chunk = {index: 0, offset: 0, sequence: doc.sequence, jwe: doc.jwe};
      await brEdvStorage.chunks.update({...options, chunk});

      const denied = new Error('Insufficient storage.');
      const jwe = {...chunk.jwe, ciphertext: chunk.jwe.ciphertext + 'aaaa'};
      let error;
      try {
        await brEdvStorage.chunks.update({
          ...options, chunk: {...chunk, jwe},
          storageGuard: async ({storage}) => {
            storage.should.equal(4);
            throw denied;
          }
        });
      } catch(e) {
        error = e;
      }
      should.exist(error);
      error.should.equal(denied);
      const {chunk: stored} = await brEdvStorage.chunks.get({
        ...options, chunkIndex: 0
      });
      stored.jwe.ciphertext.should.equal(chunk.jwe.ciphertext);
    });

  it('should fail if a chunk is inserted after preparing an upsert',
    async () => {
      const doc = structuredClone(mockData.doc1);
      await brEdvStorage.docs.insert({edvId: mockEdvId, doc});
      const options = {edvId: mockEdvId, docId: doc.id};
      const chunk = {index: 0, offset: 0, sequence: doc.sequence, jwe: doc.jwe};
      let error;
      try {
        await brEdvStorage.chunks.update({
          ...options, chunk,
          storageGuard: () => brEdvStorage.chunks.update({
            ...options, chunk: {...chunk, offset: 1}
          })
        });
      } catch(e) {
        error = e;
      }
      should.exist(error);
      error.details.httpStatusCode.should.equal(409);
      const {chunk: stored} = await brEdvStorage.chunks.get({
        ...options, chunkIndex: 0
      });
      stored.offset.should.equal(1);
    });

  it('should fail to replace a chunk removed after preparing the update',
    async () => {
      const doc = structuredClone(mockData.doc1);
      await brEdvStorage.docs.insert({edvId: mockEdvId, doc});
      const options = {edvId: mockEdvId, docId: doc.id};
      const chunk = {index: 0, offset: 0, sequence: doc.sequence, jwe: doc.jwe};
      await brEdvStorage.chunks.update({...options, chunk});

      let result;
      let error;
      try {
        result = await brEdvStorage.chunks.update({
          ...options, chunk,
          storageGuard: () => brEdvStorage.chunks.remove({
            ...options, chunkIndex: 0
          })
        });
      } catch(e) {
        error = e;
      }
      should.not.exist(result);
      should.exist(error);
      error.name.should.equal('DuplicateError');
      error.details.httpStatusCode.should.equal(409);
      const {size} = await brEdvStorage.chunks.getTotalSize(options);
      size.should.equal(0);
    });

  it('should fail to replace a newer chunk of the same size', async () => {
    const doc = structuredClone(mockData.doc1);
    await brEdvStorage.docs.insert({edvId: mockEdvId, doc});
    const options = {edvId: mockEdvId, docId: doc.id};
    const chunk = {index: 0, offset: 0, sequence: doc.sequence, jwe: doc.jwe};
    await brEdvStorage.chunks.update({...options, chunk});
    const before = await brEdvStorage.chunks.getTotalSize(options);

    const next = {...doc, sequence: doc.sequence + 1};
    let result;
    let error;
    try {
      result = await brEdvStorage.chunks.update({
        ...options, chunk,
        storageGuard: async () => {
          await brEdvStorage.docs.update({edvId: mockEdvId, doc: next});
          await brEdvStorage.chunks.update({
            ...options, chunk: {...chunk, sequence: next.sequence}
          });
        }
      });
    } catch(e) {
      error = e;
    }
    should.not.exist(result);
    should.exist(error);
    error.name.should.equal('DuplicateError');
    const after = await brEdvStorage.chunks.getTotalSize(options);
    after.size.should.equal(before.size);
    const {chunk: stored} = await brEdvStorage.chunks.get({
      ...options, chunkIndex: 0
    });
    stored.sequence.should.equal(next.sequence);
  });
});

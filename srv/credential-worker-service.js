import cds from '@sap/cds';
import { createServiceKeyJobStore, ServiceKeyJobError } from './lib/service-key-jobs.js';

export default class CredentialWorkerService extends cds.ApplicationService {
  async init() {
    const db = await cds.connect.to('db');
    // Dedicated scope alone is insufficient: named users may not claim work.
    this.before('*', req => { if (!req.user.is('system-user')) req.reject(403, 'Technical worker identity required'); });
    const handle = fn => async req => {
      const store = createServiceKeyJobStore({ db: { tx: action => action(db.tx(req)) } });
      try { return await fn(req, store); }
      catch (error) { return req.reject(error instanceof ServiceKeyJobError ? error.status : 500,
        error instanceof ServiceKeyJobError ? error.code : 'JOB_CONTROL_UNAVAILABLE'); }
    };
    this.on('registerServiceKeyTarget', handle((req, store) => store.register(req.data)));
    this.on('claimServiceKeyJob', handle((req, store) => store.claim(req.user.id)));
    this.on('getServiceKeyJob', handle((req, store) => store.get(req.data.ID, req.data.claimId, req.user.id)));
    this.on('reserveServiceKeyCreation', handle((req, store) => store.reserveCreation(req.data.ID, req.data.claimId, req.user.id)));
    this.on('recordServiceKeyJob', handle((req, store) => store.record(req.data.ID, req.data.claimId, req.user.id, req.data.event, req.data)));
    return super.init();
  }
}

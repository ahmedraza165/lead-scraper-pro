// IndexedDB wrapper for persistent lead storage

const DB_NAME = 'LeadScraperDB';
const DB_VERSION = 1;

class LeadStorage {
  constructor() {
    this.db = null;
  }

  async init() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains('leads')) {
          const leadStore = db.createObjectStore('leads', { keyPath: 'id', autoIncrement: true });
          leadStore.createIndex('name', 'name', { unique: false });
          leadStore.createIndex('scrapedAt', 'scrapedAt', { unique: false });
          leadStore.createIndex('tier', 'tier', { unique: false });
          leadStore.createIndex('mapsUrl', 'mapsUrl', { unique: true });
        }

        if (!db.objectStoreNames.contains('sessions')) {
          const sessionStore = db.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
          sessionStore.createIndex('date', 'date', { unique: false });
        }

        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      };

      request.onsuccess = (event) => {
        this.db = event.target.result;
        resolve(this.db);
      };

      request.onerror = (event) => {
        reject(event.target.error);
      };
    });
  }

  async ensureDB() {
    if (!this.db) {
      await this.init();
    }
    return this.db;
  }

  // Save a single lead (upsert by mapsUrl)
  async saveLead(lead) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');

      // Check if lead exists by mapsUrl
      const index = store.index('mapsUrl');
      const getRequest = index.get(lead.mapsUrl);

      getRequest.onsuccess = () => {
        if (getRequest.result) {
          // Update existing
          const updated = { ...getRequest.result, ...lead };
          store.put(updated);
        } else {
          // Add new
          store.add({
            ...lead,
            tier: lead.scoring?.tier || 'D'
          });
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Save multiple leads
  async saveLeads(leads) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');

      for (const lead of leads) {
        store.add({
          ...lead,
          tier: lead.scoring?.tier || 'D'
        });
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Get all leads
  async getAllLeads() {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readonly');
      const store = tx.objectStore('leads');
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Get leads by tier
  async getLeadsByTier(tier) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readonly');
      const store = tx.objectStore('leads');
      const index = store.index('tier');
      const request = index.getAll(tier);

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Delete a lead by ID
  async deleteLead(id) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');
      store.delete(id);

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Clear all leads
  async clearLeads() {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readwrite');
      const store = tx.objectStore('leads');
      store.clear();

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Save a scraping session
  async saveSession(sessionData) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      const store = tx.objectStore('sessions');
      store.add({
        ...sessionData,
        date: new Date().toISOString()
      });

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Get all sessions
  async getSessions() {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', 'readonly');
      const store = tx.objectStore('sessions');
      const request = store.getAll();

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  // Save a setting
  async saveSetting(key, value) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const store = tx.objectStore('settings');
      store.put({ key, value });

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // Get a setting
  async getSetting(key) {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readonly');
      const store = tx.objectStore('settings');
      const request = store.get(key);

      request.onsuccess = () => resolve(request.result?.value ?? null);
      request.onerror = () => reject(request.error);
    });
  }

  // Get lead count
  async getLeadCount() {
    const db = await this.ensureDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('leads', 'readonly');
      const store = tx.objectStore('leads');
      const request = store.count();

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
}

// Export singleton
const storage = new LeadStorage();

import { BrandProject, ProjectSummary } from './projectService';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mantle-projects', 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'id' });
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return; }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => { blocked = true; reject(new Error('Close other Mantle tabs and try again.')); };
  });
}

async function transaction<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    try {
      const tx = database.transaction('projects', mode);
      const request = operation(tx.objectStore('projects'));
      tx.oncomplete = () => { database.close(); resolve(request.result); };
      tx.onabort = () => { database.close(); reject(tx.error ?? request.error ?? new Error('Local storage is unavailable.')); };
      tx.onerror = () => { /* onabort reports the failure after the transaction rolls back. */ };
    } catch (error) { database.close(); reject(error); }
  });
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const projects = await transaction<BrandProject[]>('readonly', store => store.getAll());
  return projects.map(summarizeProject).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function summarizeProject(project: BrandProject): ProjectSummary {
  return { id: project.id, name: project.name, updatedAt: project.updatedAt, thumbnail: project.logos.primary };
}

export async function loadProject(id: string): Promise<BrandProject> {
  const project = await transaction<BrandProject | undefined>('readonly', store => store.get(id));
  if (!project) throw new Error('This brand could not be found in this browser.');
  return project;
}

export async function saveProject(project: BrandProject): Promise<void> {
  await transaction('readwrite', store => store.put(project));
}

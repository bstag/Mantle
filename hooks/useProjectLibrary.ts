import { useEffect, useRef, useState } from 'react';
import { BrandProject, ProjectSummary } from '../services/projectService';
import { listProjects, saveProject, summarizeProject } from '../services/projectStore';

export function useProjectLibrary(project: BrandProject | null) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [saveStatus, setSaveStatus] = useState<'saving' | 'saved' | 'error' | 'idle'>('idle');
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const queue = useRef(Promise.resolve());
  const revision = useRef(0);

  useEffect(() => {
    let cancelled = false;
    listProjects().then(entries => {
      if (cancelled) return;
      setProjects(current => {
        const merged = new Map(entries.map(entry => [entry.id, entry]));
        for (const entry of current) if (!merged.has(entry.id) || merged.get(entry.id)!.updatedAt < entry.updatedAt) merged.set(entry.id, entry);
        return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      });
      setReadError(null);
    }).catch(() => { if (!cancelled) setReadError('Could not read brands saved in this browser.'); });
    return () => { cancelled = true; };
  }, [retry]);

  useEffect(() => {
    const currentRevision = ++revision.current;
    if (!project) { setSaveStatus('idle'); return; }
    setSaveStatus('saving');
    // Serialize snapshots so an older save can never overwrite a more recent edit.
    queue.current = queue.current.then(() => saveProject(project)).then(() => {
      setProjects(entries => [...entries.filter(entry => entry.id !== project.id), summarizeProject(project)].sort((a, b) => b.updatedAt - a.updatedAt));
      if (revision.current === currentRevision) { setSaveStatus('saved'); setSaveError(null); }
    }).catch(() => {
      if (revision.current === currentRevision) {
        setSaveStatus('error');
        setSaveError('Could not save your changes in this browser.');
      }
    });
  }, [project, retry]);

  return { projects, saveStatus, storageError: saveError ?? readError, retryStorage: () => setRetry(value => value + 1) };
}

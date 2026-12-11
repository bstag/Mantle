import React, { useEffect, useRef, useState } from 'react';
import { BrandProject, ProjectSummary, downloadProject } from '../../services/projectService';

interface BrandWorkspaceProps {
  project: BrandProject | null;
  projects: ProjectSummary[];
  busy: boolean;
  saveStatus: 'saving' | 'saved' | 'error' | 'idle';
  storageError: string | null;
  onRetry: () => void;
  onNew: () => void;
  onImport: (file: File) => void;
  onOpen: (id: string) => void;
  onRename: (name: string) => void;
}

const buttonClass = 'px-4 py-2 rounded-lg border border-dim text-main hover:bg-surface disabled:opacity-50 disabled:cursor-not-allowed';

export default function BrandWorkspace({ project, projects, busy, saveStatus, storageError, onRetry, onNew, onImport, onOpen, onRename }: BrandWorkspaceProps) {
  const [showLibrary, setShowLibrary] = useState(!project);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const switchingDisabled = busy || saveStatus === 'saving' || saveStatus === 'error';

  useEffect(() => { setName(project?.name ?? ''); setRenaming(false); }, [project?.id, project?.name]);

  return (
    <section className="mb-10 rounded-2xl border border-dim bg-surface/50 p-5 space-y-4" aria-label="Brand workspace">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-serif font-bold text-main">{project?.name ?? 'Your brand workspace'}</h2>
          <p className="text-sm text-muted" role="status" aria-live="polite">
            {saveStatus === 'saving' ? 'Saving changes…' : saveStatus === 'saved' ? 'Saved in this browser' : saveStatus === 'error' ? 'Changes have not been saved' : 'Open an old brand or create a new one.'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <button className={buttonClass} onClick={onNew} disabled={switchingDisabled}>New Brand</button>
          <button className={buttonClass} onClick={() => inputRef.current?.click()} disabled={switchingDisabled}>Open Brand</button>
          <button className={buttonClass} onClick={() => setShowLibrary(value => !value)} aria-expanded={showLibrary}>My Brands ({projects.length})</button>
          {project && <button className={buttonClass} onClick={() => downloadProject(project)}>Save Project File</button>}
          {project && <button className={buttonClass} onClick={() => setRenaming(value => !value)} disabled={busy}>Rename</button>}
        </div>
      </div>
      <input ref={inputRef} type="file" accept=".zip,.json" className="hidden" aria-label="Open a Mantle brand file" onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) onImport(file);
      }} />
      {renaming && <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        if (name.trim()) { onRename(name.trim()); setRenaming(false); }
      }}>
        <input aria-label="Brand name" autoFocus maxLength={200} value={name} onChange={event => setName(event.target.value)} className="bg-page border border-dim rounded-lg px-3 py-2 text-main" />
        <button type="submit" className={buttonClass} disabled={!name.trim() || busy}>Save name</button>
        <button type="button" className={buttonClass} onClick={() => setRenaming(false)}>Cancel</button>
      </form>}
      {storageError && <div className="text-sm text-red-500" role="alert">
        <p>{storageError} Save a project file to keep a backup.</p>
        <button className={`${buttonClass} mt-2`} onClick={onRetry} disabled={busy || saveStatus === 'saving'}>Retry local storage</button>
      </div>}
      {showLibrary && <div className="border-t border-dim pt-4">
        <p className="text-sm text-muted mb-4">Brands saved here are available in this browser. Use a project file to move a brand to another device or keep a backup.</p>
        {projects.length === 0 ? <p className="text-muted text-sm">No saved brands yet. Open a Mantle ZIP package or JSON file to get started.</p> :
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {projects.map(entry => <button key={entry.id} disabled={switchingDisabled} onClick={() => onOpen(entry.id)} className="flex gap-3 items-center text-left bg-page rounded-xl p-3 border border-dim hover:border-accent disabled:opacity-50">
              {entry.thumbnail ? <img src={entry.thumbnail} alt="" className="h-14 w-14 object-contain rounded-lg bg-surface" /> : <span className="h-14 w-14 shrink-0 flex items-center justify-center rounded-lg bg-surface text-accent font-serif text-2xl">M</span>}
              <span className="min-w-0"><span className="block font-medium text-main truncate">{entry.name}</span><span className="block text-xs text-muted">Edited {new Date(entry.updatedAt).toLocaleString()}</span>{entry.id === project?.id && <span className="text-xs text-accent">Currently open</span>}</span>
            </button>)}
          </div>}
      </div>}
    </section>
  );
}

export function ImportPreview({ project, onCancel, onContinue }: { project: BrandProject; onCancel: () => void; onContinue: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialogRef.current?.showModal(); return () => dialogRef.current?.close(); }, []);
  return <dialog ref={dialogRef} onCancel={event => { event.preventDefault(); onCancel(); }} aria-labelledby="import-title" className="w-full max-w-lg bg-surface text-main rounded-2xl border border-dim p-6 backdrop:bg-black/70">
    <h2 id="import-title" className="text-2xl font-serif font-bold mb-4">Open {project.name}</h2>
    {project.logos.primary && <img src={project.logos.primary} alt="Recovered primary logo" className="h-36 w-full object-contain mb-4" />}
    <p className="font-medium">{project.identity.tagline}</p>
    <p className="text-sm text-muted mt-2 whitespace-pre-wrap">{project.identity.mission}</p>
    <p className="text-sm text-muted mt-4">Recovered {project.identity.colors.length} colors, typography, brand voice, {Number(!!project.logos.primary) + Number(!!project.logos.secondary)} main logos, and {project.logos.variations.length} variations.</p>
    {(!project.logos.primary || !project.logos.secondary) && <p className="text-sm text-muted mt-2">Some logos are missing. You can still open the identity and generate logos later.</p>}
    <p className="text-sm text-muted mt-2">This opens as a new saved brand. Your existing brands are preserved.</p>
    <div className="flex justify-end gap-2 mt-6"><button className={buttonClass} onClick={onCancel}>Cancel</button><button className="px-4 py-2 rounded-lg bg-accent text-on-accent font-semibold" onClick={onContinue}>Continue Editing</button></div>
  </dialog>;
}

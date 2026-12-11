import React, { useState } from 'react';
import JSZip from 'jszip';
import ApiKeyModal from '../app/ApiKeyModal';
import { BrandIdentity, Color, ImageSize, LogoResult, ThemeColors } from '../../types';
import { LogoDetail, VariationKind, VariationOptions } from '../../modules/brand-studio/BrandStudio';
import { processKnockout, processMonochrome, processRemoveBackground } from '../../utils/imageUtils';
import {
  IdentityDraft,
  createGeminiBrandStudio,
  derivedSecondaryPrompt,
  identityPrompt,
  identitySchema,
  logoBackdrop,
  refinePrompt,
  VARIATION_LABELS,
  variationPrompt,
  primaryLogoPrompt,
  secondaryLogoPrompt,
} from '../../modules/brand-studio/geminiBrandStudio';
import {
  DEFAULT_GEMINI_MODEL_PROFILE,
  IMAGE_CANDIDATES,
  STRATEGY_CANDIDATES,
} from '../../modules/brand-studio/geminiModelProfile';

type Run<T> =
  | { status: 'waiting' }
  | { status: 'running' }
  | { status: 'done'; ms: number; value: T }
  | { status: 'failed'; ms: number; message: string };

/** What a run was asked to do, frozen at the moment it started. */
interface RunRecord {
  mission: string;
  imageSize: ImageSize;
  startedAt: string;
  paletteSourceId: string | null;
  palette: Color[] | null;
  deriveSecondary: boolean;
  detail: LogoDetail;
  followUps: FollowUp[];
  refineInstruction: string;
  /** The palette source's dark theme, used to draw and show reversed logos. */
  dark: { background: string; ink: string } | null;
}

/** One extra image made from a finished primary logo. */
interface FollowUp {
  key: string;
  group: 'Variations' | 'In the browser, no model' | 'Refine';
  title: string;
  kind?: VariationKind;
  onDark?: boolean;
}

const FALLBACK_DARK = { background: '#111111', ink: '#FFFFFF' };

function planFollowUps(detail: LogoDetail, variations: boolean, refineInstruction: string): FollowUp[] {
  const steps: FollowUp[] = [];
  if (variations) {
    // Ask for whichever level of detail the primary is not.
    const kinds: VariationKind[] = [detail === 'simple' ? 'detailed' : 'simplified', 'reversed', 'outline'];
    for (const kind of kinds) {
      steps.push({ key: `variation:${kind}`, group: 'Variations', title: VARIATION_LABELS[kind], kind, onDark: kind === 'reversed' });
    }
    steps.push({ key: 'local:monochrome', group: 'In the browser, no model', title: 'Monochrome, exact' });
    steps.push({ key: 'local:knockout', group: 'In the browser, no model', title: 'White, for dark backgrounds', onDark: true });
    steps.push({ key: 'local:background', group: 'In the browser, no model', title: 'Background removed' });
  }
  if (refineInstruction) steps.push({ key: 'refine', group: 'Refine', title: 'Refined primary' });
  return steps;
}

/** Runs tasks a few at a time, so one logo model's follow-ups do not all hit the API at once. */
async function pooled(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) await tasks[next++]();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

const SIZES: ImageSize[] = ['1K', '2K', '4K'];
const FOLLOW_UP_GROUPS: FollowUp['group'][] = ['Variations', 'In the browser, no model', 'Refine'];
const NO_PALETTE = 'none';

// Shows through wherever a logo really is transparent.
const CHECKERBOARD: React.CSSProperties = {
  backgroundImage: 'repeating-conic-gradient(#d9d9d9 0% 25%, #ffffff 0% 50%)',
  backgroundSize: '16px 16px',
};

/**
 * Dev-only bench: one mission through several Gemini models, side by side.
 * Reached at /#compare on the dev server; never bundled for production.
 */
const ModelCompare: React.FC = () => {
  // Same storage slot as Mantle itself, so a key saved in either place serves both.
  const [apiKey, setApiKey] = useState<string | null>(() => {
    try { return localStorage.getItem('gemini_api_key'); } catch { return null; }
  });
  const [showKeyModal, setShowKeyModal] = useState(!apiKey);
  const [mission, setMission] = useState('');
  const [size, setSize] = useState<ImageSize>('1K');
  const [strategyIds, setStrategyIds] = useState<string[]>(STRATEGY_CANDIDATES.filter(c => c.id !== 'neon-4').map(c => c.id));
  const [imageIds, setImageIds] = useState<string[]>(IMAGE_CANDIDATES.map(c => c.id));
  const [paletteChoice, setPaletteChoice] = useState<string>('hydrogen-4');
  const [identities, setIdentities] = useState<Record<string, Run<IdentityDraft>>>({});
  const [logos, setLogos] = useState<Record<string, Run<LogoResult>>>({});
  const [deriveSecondary, setDeriveSecondary] = useState(true);
  const [detail, setDetail] = useState<LogoDetail>('simple');
  const [derived, setDerived] = useState<Record<string, Run<string>>>({});
  const [variations, setVariations] = useState(true);
  const [refineInstruction, setRefineInstruction] = useState('');
  const [extras, setExtras] = useState<Record<string, Record<string, Run<string>>>>({});
  const [record, setRecord] = useState<RunRecord | null>(null);
  const [notes, setNotes] = useState('');
  const [running, setRunning] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // A palette can only come from an identity model that is part of the run.
  const paletteSourceId = strategyIds.includes(paletteChoice) ? paletteChoice : NO_PALETTE;
  const followUpCalls = (variations ? 3 : 0) + (refineInstruction.trim() ? 1 : 0);
  const imageCalls = imageIds.length * (2 + (deriveSecondary ? 1 : 0) + followUpCalls);
  const callCount = strategyIds.length + imageCalls;
  const canRun = !!apiKey && !running && !!mission.trim() && callCount > 0;

  const saveKey = (key: string) => {
    try { localStorage.setItem('gemini_api_key', key); } catch { /* Use the key for this session. */ }
    setApiKey(key);
    setShowKeyModal(false);
  };

  const run = async () => {
    if (!apiKey || !canRun) return;
    const strategies = STRATEGY_CANDIDATES.filter(c => strategyIds.includes(c.id));
    const images = IMAGE_CANDIDATES.filter(c => imageIds.includes(c.id));
    const source = strategies.find(c => c.id === paletteSourceId);
    const runMission = mission.trim();
    const runSize = size;
    const runDerive = deriveSecondary;
    const runDetail = detail;
    const runRefine = refineInstruction.trim();
    const followUps = planFollowUps(runDetail, variations, runRefine);

    setRunning(true);
    setSaveError(null);
    setNotes('');
    setRecord({ mission: runMission, imageSize: runSize, startedAt: new Date().toISOString(), paletteSourceId: source?.id ?? null, palette: null, deriveSecondary: runDerive, detail: runDetail, followUps, refineInstruction: runRefine, dark: null });
    setIdentities(Object.fromEntries(strategies.map(c => [c.id, { status: 'running' }])));
    setLogos(Object.fromEntries(images.map(c => [c.id, { status: source ? 'waiting' : 'running' }])));
    setDerived(runDerive ? Object.fromEntries(images.map(c => [c.id, { status: 'waiting' }])) : {});
    setExtras(Object.fromEntries(images.map(c => [c.id, Object.fromEntries(followUps.map(step => [step.key, { status: 'waiting' } as Run<string>]))])));

    const identityRuns = new Map(strategies.map(candidate => {
      const studio = createGeminiBrandStudio(apiKey, { ...DEFAULT_GEMINI_MODEL_PROFILE, strategy: candidate.model });
      const pending = timed(() => studio.generateIdentity(runMission));
      void pending.then(result => setIdentities(previous => ({ ...previous, [candidate.id]: result })));
      return [candidate.id, pending] as const;
    }));

    const logoRuns = (async () => {
      let palette: Color[] | undefined;
      let dark = FALLBACK_DARK;
      if (source) {
        const sourceRun = await identityRuns.get(source.id)!;
        if (sourceRun.status !== 'done') {
          const failed: Run<LogoResult> = { status: 'failed', ms: 0, message: `Not run: ${source.label} did not return a palette.` };
          setLogos(Object.fromEntries(images.map(c => [c.id, failed])));
          if (runDerive) setDerived(Object.fromEntries(images.map(c => [c.id, { status: 'failed', ms: 0, message: 'Not run: no primary logo.' }])));
          return;
        }
        palette = sourceRun.value.identity.colors;
        const darkTheme = sourceRun.value.identity.theme.dark;
        dark = { background: darkTheme.background, ink: darkTheme.textPrimary };
        setRecord(previous => previous && { ...previous, palette: palette ?? null, dark });
        setLogos(Object.fromEntries(images.map(c => [c.id, { status: 'running' }])));
      }
      await Promise.all(images.map(async candidate => {
        const studio = createGeminiBrandStudio(apiKey, {
          ...DEFAULT_GEMINI_MODEL_PROFILE,
          image: candidate.model,
          imageBackground: candidate.imageBackground,
        });
        const result = await timed(() => studio.generateLogoPair(runMission, runSize, { palette, detail: runDetail }));
        setLogos(previous => ({ ...previous, [candidate.id]: result }));
        const primary = result.status === 'done' ? result.value.primary : null;
        const setExtra = (key: string, run: Run<string>) =>
          setExtras(previous => ({ ...previous, [candidate.id]: { ...previous[candidate.id], [key]: run } }));
        if (!primary) {
          const skipped: Run<string> = { status: 'failed', ms: 0, message: 'Not run: no primary logo.' };
          if (runDerive) setDerived(previous => ({ ...previous, [candidate.id]: skipped }));
          for (const step of followUps) setExtra(step.key, skipped);
          return;
        }

        const style = { palette, detail: runDetail };
        const variationOptions: VariationOptions = { palette, imageSize: runSize, darkBackground: dark.background, lightInk: dark.ink };
        const tasks: (() => Promise<void>)[] = [];
        if (runDerive) {
          tasks.push(async () => {
            setDerived(previous => ({ ...previous, [candidate.id]: { status: 'running' } }));
            const mark = await timed(() => studio.deriveSecondaryMark({ mission: runMission, primary, imageSize: runSize, ...style }));
            setDerived(previous => ({ ...previous, [candidate.id]: mark }));
          });
        }
        for (const step of followUps) {
          const work = step.kind ? () => studio.generateVariation(primary, step.kind!, variationOptions)
            : step.key === 'refine' ? () => studio.refineLogo({ image: primary, instruction: runRefine, imageSize: runSize, ...style })
            : step.key === 'local:monochrome' ? () => processMonochrome(primary)
            : step.key === 'local:knockout' ? () => processKnockout(primary)
            : () => processRemoveBackground(primary);
          tasks.push(async () => {
            setExtra(step.key, { status: 'running' });
            setExtra(step.key, await timed(work));
          });
        }
        await pooled(tasks, 2);
      }));
    })();

    await Promise.all([...identityRuns.values(), logoRuns]);
    setRunning(false);
  };

  const save = async () => {
    if (!record || running) return;
    setSaveError(null);
    try {
      await downloadRun(record, identities, logos, derived, extras, notes);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'The run could not be saved.');
    }
  };

  return (
    <div className="min-h-screen bg-page text-main">
      {showKeyModal && <ApiKeyModal onSave={saveKey} onClose={() => setShowKeyModal(false)} />}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-10">
        <header className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h1 className="text-3xl font-bold font-serif tracking-wide">Model compare</h1>
            <p className="text-muted mt-1">One mission, several Gemini models. Development only.</p>
          </div>
          <div className="flex items-center gap-4 text-sm">
            {apiKey && <button type="button" disabled={running} onClick={() => setShowKeyModal(true)} className="underline text-muted hover:text-main">Change API key</button>}
            <a href="#" className="underline text-muted hover:text-main">Back to Mantle</a>
          </div>
        </header>

        {!apiKey && (
          <div role="alert" className="p-4 border border-dim rounded-lg bg-surface flex flex-wrap items-center justify-between gap-3">
            <span>A Gemini API key is needed to run a comparison.</span>
            <button type="button" onClick={() => setShowKeyModal(true)} className="py-2 px-4 rounded-lg bg-accent text-on-accent font-semibold hover:opacity-90">Add API key</button>
          </div>
        )}

        <section className="bg-surface border border-dim rounded-2xl p-6 space-y-6">
          <div>
            <label htmlFor="compare-mission" className="block text-sm font-medium text-muted uppercase tracking-wider mb-2">Mission</label>
            <textarea id="compare-mission" rows={7} value={mission} disabled={running} onChange={event => setMission(event.target.value)}
              placeholder="A logistics firm requiring ironclad reliability…"
              className="w-full bg-page border border-dim rounded-lg p-3 text-main placeholder-muted resize-y" />
              <p className="text-xs text-muted mt-1">{mission.trim().split(/\s+/).filter(Boolean).length} words, {mission.length} characters. Mantle itself accepts up to 5000 characters.</p>
          </div>

          <div className="grid md:grid-cols-2 gap-6">
            <CandidatePicker legend="Identity models" candidates={STRATEGY_CANDIDATES} selected={strategyIds} onChange={setStrategyIds} disabled={running} />
            <CandidatePicker legend="Logo models" candidates={IMAGE_CANDIDATES} selected={imageIds} onChange={setImageIds} disabled={running} />
          </div>

          <div>
            <label htmlFor="compare-palette" className="block text-sm font-medium text-muted uppercase tracking-wider mb-2">Logo colours</label>
            <select id="compare-palette" value={paletteSourceId} disabled={running} onChange={event => setPaletteChoice(event.target.value)}
              className="bg-page border border-dim rounded-lg p-2 text-main max-w-full">
              {STRATEGY_CANDIDATES.filter(c => strategyIds.includes(c.id)).map(candidate => (
                <option key={candidate.id} value={candidate.id}>Palette from {candidate.label}</option>
              ))}
              <option value={NO_PALETTE}>No palette: each logo model picks its own</option>
            </select>
            <p className="text-sm text-muted mt-1">
              {paletteSourceId === NO_PALETTE
                ? 'Logos start at once, without seeing the identity. This is how Mantle works today.'
                : 'Logos wait for this identity, then every logo model gets the same palette.'}
            </p>
          </div>

          <div>
            <label htmlFor="compare-detail" className="block text-sm font-medium text-muted uppercase tracking-wider mb-2">Logo style</label>
            <select id="compare-detail" value={detail} disabled={running} onChange={event => setDetail(event.target.value as LogoDetail)}
              className="bg-page border border-dim rounded-lg p-2 text-main max-w-full">
              <option value="simple">Simple: a few solid shapes, for icons and small sizes</option>
              <option value="detailed">Detailed: no limit, for print such as a business card</option>
            </select>
            <p className="text-sm text-muted mt-1">
              {detail === 'simple'
                ? 'Adds a limit of five solid shapes, with no fine lines and no enclosing badge or ring.'
                : 'The prompts as they were before the simplicity rule.'}
            </p>
          </div>

          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1" checked={deriveSecondary} disabled={running} onChange={event => setDeriveSecondary(event.target.checked)} />
            <span>
              <span className="font-medium">Also derive a secondary mark from each primary</span>
              <span className="block text-sm text-muted">Once a primary is drawn, it is sent back to the same model to make an icon-only companion. Shown beside the independent secondary. One extra image call per logo model.</span>
            </span>
          </label>

          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1" checked={variations} disabled={running} onChange={event => setVariations(event.target.checked)} />
            <span>
              <span className="font-medium">Also make variations of each primary</span>
              <span className="block text-sm text-muted">
                Three from the model: {detail === 'simple' ? 'a detailed print version' : 'a simplified icon'}, a reversed version for dark backgrounds and an outline.
                Three in the browser at no cost: an exact monochrome, a white version for dark backgrounds and a background removal. Three extra image calls per logo model.
              </span>
            </span>
          </label>

          <div>
            <label htmlFor="compare-refine" className="block text-sm font-medium text-muted uppercase tracking-wider mb-2">Refine instruction (optional)</label>
            <input id="compare-refine" type="text" value={refineInstruction} disabled={running} onChange={event => setRefineInstruction(event.target.value)}
              placeholder="Make the lines thicker and round the corners"
              className="w-full bg-page border border-dim rounded-lg p-3 text-main placeholder-muted" />
            <p className="text-sm text-muted mt-1">Applied to each primary, to see how well a model changes one thing and leaves the rest. One extra image call per logo model.</p>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <div className="flex bg-page p-1 rounded-lg border border-dim" role="group" aria-label="Logo resolution">
              {SIZES.map(option => (
                <button key={option} type="button" disabled={running} onClick={() => setSize(option)} aria-pressed={size === option}
                  className={`px-4 py-1.5 text-sm font-medium rounded-md ${size === option ? 'bg-accent text-on-accent' : 'text-muted hover:text-main'}`}>
                  {option}
                </button>
              ))}
            </div>
            <button type="button" onClick={run} disabled={!canRun}
              className={`py-2.5 px-6 rounded-lg font-semibold ${canRun ? 'bg-accent text-on-accent hover:opacity-90' : 'bg-dim text-muted opacity-50 cursor-not-allowed'}`}>
              {running ? 'Running…' : 'Run comparison'}
            </button>
            <p className="text-sm text-muted">
              Billed to your key: {strategyIds.length} text {plural(strategyIds.length, 'call')} and {imageCalls} image {plural(imageCalls, 'call')}.
            </p>
          </div>
        </section>

        {Object.keys(identities).length > 0 && (
          <section>
            <h2 className="text-xl font-bold font-serif mb-4">Identity</h2>
            <div className="grid gap-6 lg:grid-cols-3">
              {STRATEGY_CANDIDATES.filter(c => identities[c.id]).map(candidate => (
                <ResultCard key={candidate.id} label={candidate.label} model={candidate.model} run={identities[candidate.id]}
                  badge={record?.paletteSourceId === candidate.id ? 'Palette source' : undefined}>
                  {value => <>
                    {value.repairs.length > 0 && (
                      <div role="note" className="text-sm border border-amber-500/50 text-amber-500 rounded-lg p-3">
                        <p className="font-medium">Mantle repaired {value.repairs.length} colour {plural(value.repairs.length, 'code')} from this model:</p>
                        <ul className="mt-1 font-mono text-xs space-y-0.5">
                          {value.repairs.map(repair => <li key={repair}>{repair}</li>)}
                        </ul>
                      </div>
                    )}
                    <IdentitySummary identity={value.identity} />
                  </>}
                </ResultCard>
              ))}
            </div>
          </section>
        )}

        {Object.keys(logos).length > 0 && (
          <section>
            <h2 className="text-xl font-bold font-serif mb-1">Logos</h2>
            <p className="text-sm text-muted mb-4">The time on each card covers the primary and the independent secondary, requested together, and excludes any wait for the palette. Every other tile shows its own time. The checkerboard shows through transparent pixels; reversed logos sit on the identity's dark background.</p>
            {record?.palette && (
              <div className="flex flex-wrap items-center gap-2 mb-4 text-sm">
                <span className="text-muted">Palette given to every logo model:</span>
                {record.palette.map((color, index) => (
                  <span key={`${color.hex}-${index}`} className="inline-flex items-center gap-1.5">
                    <span className="w-4 h-4 rounded border border-dim" style={{ backgroundColor: color.hex }} />
                    <code className="text-xs">{color.hex}</code>
                  </span>
                ))}
              </div>
            )}
            <div className="grid gap-6 lg:grid-cols-3">
              {IMAGE_CANDIDATES.filter(c => logos[c.id]).map(candidate => (
                <ResultCard key={candidate.id} label={candidate.label} model={candidate.model} run={logos[candidate.id]}>
                  {value => <>
                    <div className="grid grid-cols-2 gap-3">
                      <LogoTile title="Primary" image={value.primary} />
                      <LogoTile title={derived[candidate.id] ? 'Secondary, independent' : 'Secondary'} image={value.secondary} />
                      {derived[candidate.id] && <RunTile title="Secondary, from primary" run={derived[candidate.id]} />}
                    </div>
                    {FOLLOW_UP_GROUPS.map(group => {
                      const steps = (record?.followUps ?? []).filter(step => step.group === group && extras[candidate.id]?.[step.key]);
                      if (steps.length === 0) return null;
                      return (
                        <div key={group}>
                          <h4 className="text-xs font-medium text-muted uppercase tracking-wider mb-2">{group}</h4>
                          <div className="grid grid-cols-2 gap-3">
                            {steps.map(step => (
                              <RunTile key={step.key} title={step.title} run={extras[candidate.id][step.key]}
                                backdrop={step.onDark ? { backgroundColor: (record?.dark ?? FALLBACK_DARK).background } : undefined} />
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </>}
                </ResultCard>
              ))}
            </div>
          </section>
        )}

        {record && (
          <section className="bg-surface border border-dim rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="text-xl font-bold font-serif">Save this run</h2>
              <p className="text-sm text-muted mt-1">Downloads a ZIP with the mission, every prompt as sent, each model's settings, timings and output, and every logo, variation and refinement as an image file.</p>
            </div>
            <div>
              <label htmlFor="compare-notes" className="block text-sm font-medium text-muted uppercase tracking-wider mb-2">Your verdict (optional, saved with the run)</label>
              <textarea id="compare-notes" rows={3} value={notes} onChange={event => setNotes(event.target.value)}
                placeholder="Which outputs were best, and why…"
                className="w-full bg-page border border-dim rounded-lg p-3 text-main placeholder-muted resize-none" />
            </div>
            <button type="button" onClick={save} disabled={running}
              className={`py-2.5 px-6 rounded-lg font-semibold ${running ? 'bg-dim text-muted opacity-50 cursor-not-allowed' : 'bg-accent text-on-accent hover:opacity-90'}`}>
              {running ? 'Waiting for the run to finish…' : 'Save run'}
            </button>
            {saveError && <p role="alert" className="text-sm text-red-500">{saveError}</p>}
          </section>
        )}
      </main>
    </div>
  );
};

export default ModelCompare;

/** Writes the run as an eval case: run.json plus one image file per logo. */
async function downloadRun(
  record: RunRecord,
  identities: Record<string, Run<IdentityDraft>>,
  logos: Record<string, Run<LogoResult>>,
  derived: Record<string, Run<string>>,
  extras: Record<string, Record<string, Run<string>>>,
  notes: string,
): Promise<void> {
  const zip = new JSZip();
  const style = { palette: record.palette ?? undefined, detail: record.detail };
  const dark = record.dark ?? FALLBACK_DARK;
  const variationOptions: VariationOptions = { palette: style.palette, imageSize: record.imageSize, darkBackground: dark.background, lightInk: dark.ink };
  const source = STRATEGY_CANDIDATES.find(c => c.id === record.paletteSourceId);

  const logoResults = IMAGE_CANDIDATES.filter(c => logos[c.id]).map(candidate => {
    const run = logos[candidate.id];
    const backdrop = logoBackdrop(candidate.imageBackground);
    const files: Record<string, string> = {};
    if (run.status === 'done') {
      for (const kind of ['primary', 'secondary'] as const) {
        const image = parseDataUrl(run.value[kind]);
        if (!image) continue;
        files[kind] = `logos/${candidate.id}-${kind}.${image.extension}`;
        zip.file(files[kind], image.base64, { base64: true });
      }
    }
    return {
      id: candidate.id,
      label: candidate.label,
      model: candidate.model,
      config: {
        responseModalities: ['IMAGE'],
        imageConfig: { aspectRatio: '1:1', imageSize: record.imageSize, ...(candidate.imageBackground ? { background: candidate.imageBackground } : {}) },
      },
      prompts: {
        primary: primaryLogoPrompt(record.mission, backdrop, style),
        secondary: secondaryLogoPrompt(record.mission, backdrop, style),
      },
      ...outcome(run),
      files,
      derivedSecondary: derivedEntry(zip, candidate.id, derived[candidate.id], files.primary, derivedSecondaryPrompt(record.mission, backdrop, style)),
      followUps: record.followUps.filter(step => extras[candidate.id]?.[step.key]).map(step => {
        const stepRun = extras[candidate.id][step.key];
        const image = stepRun.status === 'done' ? parseDataUrl(stepRun.value) : null;
        const file = image ? `logos/${candidate.id}-${step.key.replace(':', '-')}.${image.extension}` : null;
        if (image && file) zip.file(file, image.base64, { base64: true });
        return {
          key: step.key,
          group: step.group,
          title: step.title,
          madeBy: step.key.startsWith('local:') ? 'browser' : 'model',
          prompt: step.kind ? variationPrompt(step.kind, backdrop, variationOptions)
            : step.key === 'refine' ? refinePrompt(record.refineInstruction, backdrop, style)
            : null,
          inputImage: files.primary ?? null,
          ...outcome(stepRun),
          file,
        };
      }),
    };
  });

  const manifest = {
    format: 'mantle-model-eval',
    version: 5,
    savedAt: new Date().toISOString(),
    startedAt: record.startedAt,
    mission: record.mission,
    imageSize: record.imageSize,
    logoDetail: record.detail,
    refineInstruction: record.refineInstruction || null,
    darkTheme: record.dark,
    notes: notes.trim(),
    paletteSource: source ? { id: source.id, label: source.label, model: source.model } : null,
    palette: record.palette,
    identity: {
      prompt: identityPrompt(record.mission),
      responseMimeType: 'application/json',
      responseSchema: identitySchema,
      results: STRATEGY_CANDIDATES.filter(c => identities[c.id]).map(candidate => {
        const run = identities[candidate.id];
        return {
          id: candidate.id,
          label: candidate.label,
          model: candidate.model,
          ...outcome(run),
          repairs: run.status === 'done' ? run.value.repairs : [],
          output: run.status === 'done' ? run.value.identity : null,
        };
      }),
    },
    logos: { results: logoResults },
  };
  zip.file('run.json', JSON.stringify(manifest, null, 2));

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `mantle-eval-${slug(record.mission)}-${record.startedAt.replace(/[:.]/g, '-')}.zip`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The derived secondary for one logo model, or null when the run did not ask for one. */
function derivedEntry(zip: JSZip, id: string, run: Run<string> | undefined, inputFile: string | undefined, prompt: string) {
  if (!run) return null;
  const image = run.status === 'done' ? parseDataUrl(run.value) : null;
  const file = image ? `logos/${id}-secondary-derived.${image.extension}` : null;
  if (image && file) zip.file(file, image.base64, { base64: true });
  return { prompt, inputImage: inputFile ?? null, ...outcome(run), file };
}

function outcome(run: Run<unknown>): { status: string; seconds: number | null; error: string | null } {
  if (run.status === 'done') return { status: 'done', seconds: round(run.ms / 1000), error: null };
  if (run.status === 'failed') return { status: 'failed', seconds: round(run.ms / 1000), error: run.message };
  return { status: run.status, seconds: null, error: null };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseDataUrl(value: string | null): { extension: string; base64: string } | null {
  const match = value ? /^data:image\/([a-z0-9.+-]+);base64,(.+)$/i.exec(value) : null;
  if (!match) return null;
  const subtype = match[1].toLowerCase();
  return { extension: subtype === 'jpeg' ? 'jpg' : subtype.replace(/\+.*$/, ''), base64: match[2] };
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'run';
}

async function timed<T>(work: () => Promise<T>): Promise<Run<T>> {
  const started = performance.now();
  try {
    const value = await work();
    return { status: 'done', ms: performance.now() - started, value };
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    const message = `${error instanceof Error ? error.message : String(error)}${cause}`;
    return { status: 'failed', ms: performance.now() - started, message };
  }
}

function plural(count: number, word: string): string {
  return count === 1 ? word : `${word}s`;
}

interface PickerProps {
  legend: string;
  candidates: readonly { id: string; label: string; note: string; model: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
}

const CandidatePicker: React.FC<PickerProps> = ({ legend, candidates, selected, onChange, disabled }) => (
  <fieldset className="space-y-2" disabled={disabled}>
    <legend className="text-sm font-medium text-muted uppercase tracking-wider mb-2">{legend}</legend>
    {candidates.map(candidate => (
      <label key={candidate.id} className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1" checked={selected.includes(candidate.id)}
          onChange={event => onChange(event.target.checked ? [...selected, candidate.id] : selected.filter(id => id !== candidate.id))} />
        <span>
          <span className="font-medium">{candidate.label}</span> <code className="text-xs text-muted">{candidate.model}</code>
          <span className="block text-sm text-muted">{candidate.note}</span>
        </span>
      </label>
    ))}
  </fieldset>
);

interface ResultCardProps<T> {
  label: string;
  model: string;
  run: Run<T>;
  badge?: string;
  children: (value: T) => React.ReactNode;
}

function ResultCard<T>({ label, model, run, badge, children }: ResultCardProps<T>) {
  return (
    <article className="bg-surface border border-dim rounded-2xl p-5 space-y-4 min-w-0">
      <header className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-semibold">
            {label}
            {badge && <span className="ml-2 align-middle text-xs font-medium px-2 py-0.5 rounded-full border border-dim text-muted">{badge}</span>}
          </h3>
          <code className="text-xs text-muted break-all">{model}</code>
        </div>
        <span className="text-sm tabular-nums text-muted whitespace-nowrap" role="status">
          {run.status === 'waiting' ? 'Waiting for palette…' : run.status === 'running' ? 'Running…' : `${(run.ms / 1000).toFixed(1)} s`}
        </span>
      </header>
      {run.status === 'failed' && <p role="alert" className="text-sm text-red-500 break-words">{run.message}</p>}
      {run.status === 'done' && children(run.value)}
    </article>
  );
}

const IdentitySummary: React.FC<{ identity: BrandIdentity }> = ({ identity }) => (
  <div className="space-y-4 text-sm">
    <p className="text-lg font-serif">“{identity.tagline}”</p>
    <p className="text-muted">{identity.brandVoice}</p>
    <ul className="space-y-1.5">
      {identity.colors.map((color, index) => (
        <li key={`${color.hex}-${index}`} className="flex items-center gap-2">
          <span className="w-6 h-6 rounded border border-dim shrink-0" style={{ backgroundColor: color.hex }} />
          <code className="text-xs">{color.hex}</code>
          <span className="truncate">{color.name}</span>
          <span className="text-muted truncate">· {color.usage}</span>
        </li>
      ))}
    </ul>
    <div className="grid grid-cols-2 gap-3">
      <ThemeSwatch title="Light" theme={identity.theme.light} />
      <ThemeSwatch title="Dark" theme={identity.theme.dark} />
    </div>
    <div>
      <p><span className="text-muted">Headers:</span> {identity.typography.headerFamily}</p>
      <p><span className="text-muted">Body:</span> {identity.typography.bodyFamily}</p>
      <p className="text-muted mt-1">{identity.typography.reasoning}</p>
    </div>
  </div>
);

const ThemeSwatch: React.FC<{ title: string; theme: ThemeColors }> = ({ title, theme }) => (
  <div className="rounded-lg p-3 border" style={{ backgroundColor: theme.background, borderColor: theme.border }}>
    <div className="rounded p-2 border" style={{ backgroundColor: theme.surface, borderColor: theme.border }}>
      <p className="font-semibold" style={{ color: theme.textPrimary }}>{title}</p>
      <p className="text-xs" style={{ color: theme.textSecondary }}>Secondary text</p>
      <span className="inline-block mt-2 w-10 h-2 rounded" style={{ backgroundColor: theme.accent }} />
    </div>
  </div>
);

const RunTile: React.FC<{ title: string; run: Run<string>; backdrop?: React.CSSProperties }> = ({ title, run, backdrop }) => {
  if (run.status === 'done') return <LogoTile title={`${title} · ${(run.ms / 1000).toFixed(1)} s`} image={run.value} backdrop={backdrop} />;
  return (
    <figure>
      <div className="aspect-square rounded-lg border border-dim flex items-center justify-center p-3 text-center text-xs text-muted">
        {run.status === 'failed'
          ? <span role="alert" className="text-red-500 break-words">{run.message}</span>
          : run.status === 'waiting' ? 'Waiting…' : 'Drawing…'}
      </div>
      <figcaption className="text-xs text-muted mt-1">{title}</figcaption>
    </figure>
  );
};

const LogoTile: React.FC<{ title: string; image: string | null; backdrop?: React.CSSProperties }> = ({ title, image, backdrop }) => (
  <figure>
    <div className="aspect-square rounded-lg overflow-hidden border border-dim" style={backdrop ?? CHECKERBOARD}>
      {image && <img src={image} alt={`${title} logo`} className="w-full h-full object-contain" />}
    </div>
    <figcaption className="text-xs text-muted mt-1">{title}</figcaption>
  </figure>
);

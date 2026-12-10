import React, { useState, useEffect, useMemo, useRef } from 'react';
import GeneratorForm from './components/app/GeneratorForm';
import BrandDashboard from './components/dashboard/BrandDashboard';
import ApiKeyModal from './components/app/ApiKeyModal';
import BrandWorkspace, { ImportPreview } from './components/app/BrandWorkspace';
import LandingPage from './components/landing/LandingPage';
import FeaturesPage from './components/features/FeaturesPage';
import Navbar from './components/app/Navbar';
import Hero from './components/landing/Hero';
import Footer from './components/common/Footer';
import { LoadedExample } from './services/exampleService';
import { ImageSize } from './types';
import { BrandStudio, BrandStudioError, LogoDetail, LogoKind } from './modules/brand-studio/BrandStudio';
import { processKnockout, processMonochrome } from './utils/imageUtils';
import { createGeminiBrandStudio } from './modules/brand-studio/geminiBrandStudio';
import { BrandProject, createProject, importProject } from './services/projectService';
import { loadProject } from './services/projectStore';
import { useProjectLibrary } from './hooks/useProjectLibrary';

type ViewState = 'landing' | 'features' | 'app' | 'example-preview';

const App: React.FC = () => {
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [currentView, setCurrentView] = useState<ViewState>('landing');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isOpening, setIsOpening] = useState(false);
  const [dashboardBusy, setDashboardBusy] = useState(false);
  const [project, setProject] = useState<BrandProject | null>(null);
  const [importPreview, setImportPreview] = useState<BrandProject | null>(null);
  const [example, setExample] = useState<LoadedExample | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [showKeyModal, setShowKeyModal] = useState(false);
  const pendingKey = useRef<((studio: BrandStudio | null) => void) | null>(null);
  const brandStudio = useMemo(() => apiKey ? createGeminiBrandStudio(apiKey) : null, [apiKey]);
  const library = useProjectLibrary(project);
  const busy = isGenerating || isOpening || dashboardBusy || showKeyModal || !!importPreview;
  const canSwitch = !busy && library.saveStatus !== 'saving' && library.saveStatus !== 'error';

  useEffect(() => {
    try {
      const storedKey = localStorage.getItem('gemini_api_key');
      if (storedKey) { setApiKey(storedKey); setCurrentView('app'); }
      const storedTheme = localStorage.getItem('theme');
      if (storedTheme === 'light' || storedTheme === 'dark') setTheme(storedTheme);
    } catch { /* Brands can still be opened when browser preferences are unavailable. */ }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('theme', theme); } catch { /* Keep the session theme. */ }
  }, [theme]);

  const toggleTheme = () => setTheme(previous => previous === 'light' ? 'dark' : 'light');

  const handleSaveKey = (key: string) => {
    try { localStorage.setItem('gemini_api_key', key); } catch { /* Use the key for this session. */ }
    setApiKey(key);
    setShowKeyModal(false);
    pendingKey.current?.(createGeminiBrandStudio(key));
    pendingKey.current = null;
  };

  const handleCloseKey = () => {
    setShowKeyModal(false);
    pendingKey.current?.(null);
    pendingKey.current = null;
  };

  const ensureStudio = (): Promise<BrandStudio | null> => {
    if (brandStudio) return Promise.resolve(brandStudio);
    setShowKeyModal(true);
    return new Promise(resolve => { pendingKey.current = resolve; });
  };

  const handleClearKey = () => {
    if (busy) return;
    try { localStorage.removeItem('gemini_api_key'); } catch { /* Still clear the session key. */ }
    setApiKey(null);
    setShowKeyModal(true);
  };

  const handleGenerate = async (mission: string, size: ImageSize, logoDetail: LogoDetail) => {
    if (busy) return;
    setIsGenerating(true);
    setError(null);
    try {
      const studio = await ensureStudio();
      if (!studio) return;
      const draft = await studio.generateBrand({ mission, imageSize: size, logoDetail });
      setProject(createProject(draft.identity, draft.logos, undefined, size, logoDetail));
      if (!draft.logos.secondary) setError('The secondary mark could not be drawn. Use Regenerate on its card to try again.');
    } catch (err: unknown) { setError(toUserMessage(err)); }
    finally { setIsGenerating(false); }
  };

  const handleUpdateLogo = (type: LogoKind, newImage: string) => {
    const id = project?.id;
    setProject(previous => previous && previous.id === id ? { ...previous, updatedAt: Date.now(), logos: { ...previous.logos, [type]: newImage } } : previous);
  };

  const handleRegenerateLogo = async (type: LogoKind, feedback?: string) => {
    if (!project) return;
    const studio = await ensureStudio();
    if (!studio) return;
    // Every later logo step carries the brand's palette and style, so the result stays on-brand.
    const newImage = await studio.regenerateLogo({
      mission: project.identity.mission, kind: type, feedback, imageSize: project.imageSize,
      palette: project.identity.colors, detail: project.logoDetail,
      primary: type === 'secondary' ? project.logos.primary ?? undefined : undefined,
    });
    handleUpdateLogo(type, newImage);
  };

  const handleRefineLogo = async (type: LogoKind, instruction: string) => {
    const image = project?.logos[type];
    if (!project || !image) return;
    const studio = await ensureStudio();
    if (!studio) return;
    handleUpdateLogo(type, await studio.refineLogo({
      image, instruction, imageSize: project.imageSize, palette: project.identity.colors, detail: project.logoDetail,
    }));
  };

  const handleGenerateVariations = async () => {
    if (!project?.logos.primary) return;
    const studio = await ensureStudio();
    if (!studio) return;
    const id = project.id;
    const primary = project.logos.primary;
    const dark = project.identity.theme.dark;
    // The model draws the versions that need judgement. The single-colour
    // versions are converted in the browser, which is exact and costs nothing.
    const [drawn, monochrome, white] = await Promise.all([
      studio.generateVariations(primary, {
        kinds: [project.logoDetail === 'simple' ? 'detailed' : 'simplified', 'reversed', 'outline'],
        palette: project.identity.colors, imageSize: project.imageSize,
        darkBackground: dark.background, lightInk: dark.textPrimary,
      }),
      processMonochrome(primary),
      processKnockout(primary),
    ]);
    const variations = [
      ...drawn,
      { name: 'monochrome', label: 'Monochrome (B&W)', image: monochrome },
      { name: 'white', label: 'White (Dark Backgrounds)', image: white },
    ];
    setProject(previous => previous && previous.id === id ? { ...previous, updatedAt: Date.now(), logos: { ...previous.logos, variations } } : previous);
  };

  const handleImport = async (file: File) => {
    if (!canSwitch) return;
    setIsOpening(true);
    setError(null);
    try { setImportPreview(await importProject(file)); }
    catch (err) { setError(err instanceof SyntaxError ? 'This file does not contain valid brand JSON.' : toUserMessage(err)); }
    finally { setIsOpening(false); }
  };

  const handleOpen = async (id: string) => {
    if (!canSwitch) return;
    setIsOpening(true);
    setError(null);
    try { setProject(await loadProject(id)); }
    catch (err) { setError(toUserMessage(err)); }
    finally { setIsOpening(false); }
  };

  if (currentView === 'landing') {
    return <LandingPage onEnter={() => setCurrentView('app')} onLearnMore={() => setCurrentView('features')} onViewExample={loaded => {
      setExample(loaded); setCurrentView('example-preview');
    }} theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (currentView === 'features') {
    return <FeaturesPage onBack={() => setCurrentView('landing')} onEnter={() => setCurrentView('app')} theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (currentView === 'example-preview' && example) {
    const exit = () => { setExample(null); setCurrentView('landing'); };
    return <div className="min-h-screen bg-page text-main transition-colors duration-300">
      <Navbar onLogoClick={exit} hasApiKey={false} theme={theme} onToggleTheme={toggleTheme} />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="mb-8 p-4 bg-accent/10 border border-accent/30 rounded-lg flex flex-wrap gap-3 items-center justify-between">
          <span className="text-main font-medium">Viewing Example Brand — read-only preview</span>
          <button onClick={exit} className="px-4 py-2 bg-surface border border-dim rounded-lg">← Back to Gallery</button>
        </div>
        <BrandDashboard data={example.identity} logos={example.logos} isReadOnly />
      </main>
      <Footer />
    </div>;
  }

  return <div className="min-h-screen bg-page text-main selection:bg-accent selection:text-on-accent transition-colors duration-300">
    {showKeyModal && <ApiKeyModal onSave={handleSaveKey} onClose={handleCloseKey} />}
    {importPreview && <ImportPreview project={importPreview} onCancel={() => setImportPreview(null)} onContinue={() => {
      setProject(importPreview); setImportPreview(null); setError(null);
    }} />}
    <Navbar onLogoClick={() => { if (!busy) setCurrentView('landing'); }} onClearKey={handleClearKey} hasApiKey={!!apiKey} theme={theme} onToggleTheme={toggleTheme} />
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 relative">
      <BrandWorkspace project={project} projects={library.projects} busy={busy} saveStatus={library.saveStatus} storageError={library.storageError}
        onRetry={library.retryStorage} onImport={handleImport} onOpen={handleOpen}
        onNew={() => { if (canSwitch) { setProject(null); setError(null); } }}
        onRename={name => setProject(previous => previous ? { ...previous, name, updatedAt: Date.now() } : previous)} />
      {isOpening && <p role="status" className="text-muted mb-6">Opening brand…</p>}
      {error && <div role="alert" className="max-w-3xl mx-auto mb-8 p-4 border border-red-500/50 rounded-lg text-red-500">{error}</div>}
      {!project && <>
        {!isGenerating && <Hero />}
        <GeneratorForm onGenerate={handleGenerate} isGenerating={busy} />
      </>}
      {project && <BrandDashboard key={project.id} data={project.identity} logos={project.logos} onBusyChange={setDashboardBusy}
        onUpdateLogo={handleUpdateLogo} onRegenerateLogo={handleRegenerateLogo} onRefineLogo={handleRefineLogo} onGenerateVariations={handleGenerateVariations} />}
    </main>
    <Footer />
  </div>;
};

export default App;

function toUserMessage(error: unknown): string {
  if (error instanceof BrandStudioError) return error.message;
  return error instanceof Error ? error.message : 'An unexpected error occurred. Please try again.';
}

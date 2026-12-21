import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BookmarkPlus,
  Check,
  Copy,
  Download,
  Layers,
  Play,
  Plus,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import {
  createDefaultConfig,
  fieldsToJsonSchema,
  jsonSchemaToFields,
} from '../lib/defaults.ts';
import { computeClientFingerprint } from '../lib/toolCompiler.ts';
import type {
  RecencyWindow,
  SchemaFieldDef,
  SchemaStrategy,
  SearchDepthMode,
  SearchModelId,
  SearchPlaybook,
  SearchRunConfig,
  ThinkingLevelChoice,
} from '../types/search.ts';

interface PlaybooksViewProps {
  playbooks: SearchPlaybook[];
  activeConsoleConfig: SearchRunConfig;
  onSavePlaybook: (playbook: SearchPlaybook) => Promise<void>;
  onDeletePlaybook: (id: string) => Promise<void>;
  onLoadPlaybook: (config: SearchRunConfig, runImmediately?: boolean) => void;
}

const CATEGORIES = ['All', 'Legal', 'Technical', 'Verification', 'Research', 'General'] as const;

const SEARCH_MODELS: Array<{ id: SearchModelId; label: string }> = [
  { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Default)' },
  { id: 'gemini-4-neon', label: 'gemini-4-neon (Complex synthesis)' },
  { id: 'gemini-4-carbon', label: 'gemini-4-carbon (Deepest reasoning)' },
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Fastest)' },
  { id: 'deep-research-preview-04-2026', label: 'deep-research-preview-04-2026 (Agent)' },
];

export function PlaybooksView({
  playbooks,
  activeConsoleConfig,
  onSavePlaybook,
  onDeletePlaybook,
  onLoadPlaybook,
}: PlaybooksViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [selectedId, setSelectedId] = useState<string | null>(() => playbooks[0]?.id ?? null);

  const [draft, setDraft] = useState<SearchPlaybook | null>(() => playbooks[0] ?? null);
  const [schemaTab, setSchemaTab] = useState<'visual' | 'raw'>('visual');
  const [rawSchemaText, setRawSchemaText] = useState('');
  const [rawSchemaError, setRawSchemaError] = useState<string | null>(null);
  const [newRubricInput, setNewRubricInput] = useState('');
  const [newUrlInput, setNewUrlInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const selectedPlaybook = useMemo(
    () => playbooks.find((p) => p.id === selectedId) || null,
    [playbooks, selectedId]
  );

  // Sync draft when switching selected playbook
  useEffect(() => {
    if (selectedPlaybook) {
      setDraft(JSON.parse(JSON.stringify(selectedPlaybook)));
      setRawSchemaText(JSON.stringify(selectedPlaybook.config.responseSchema, null, 2));
      setRawSchemaError(null);
      setJustSaved(false);
    } else if (playbooks.length > 0 && !selectedId) {
      const first = playbooks[0];
      setSelectedId(first.id);
      setDraft(JSON.parse(JSON.stringify(first)));
      setRawSchemaText(JSON.stringify(first.config.responseSchema, null, 2));
    } else if (playbooks.length === 0) {
      setDraft(null);
    }
  }, [selectedId, selectedPlaybook, playbooks.length]);

  const filteredPlaybooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return playbooks.filter((p) => {
      if (categoryFilter !== 'All' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.config.model.toLowerCase().includes(q) ||
        p.config.toolName.toLowerCase().includes(q)
      );
    });
  }, [playbooks, searchQuery, categoryFilter]);

  const fields = useMemo(
    () => (draft ? jsonSchemaToFields(draft.config.responseSchema) : []),
    [draft]
  );

  const fingerprint = useMemo(
    () => (draft ? computeClientFingerprint(draft.config) : ''),
    [draft]
  );

  const updateDraftConfig = (patch: Partial<SearchRunConfig>) => {
    if (!draft) return;
    setJustSaved(false);
    setDraft({
      ...draft,
      config: { ...draft.config, ...patch },
    });
  };

  const updateFields = (nextFields: SchemaFieldDef[]) => {
    const nextSchema = fieldsToJsonSchema(nextFields);
    updateDraftConfig({ responseSchema: nextSchema });
    setRawSchemaText(JSON.stringify(nextSchema, null, 2));
    setRawSchemaError(null);
  };

  const handleRawSchemaChange = (val: string) => {
    setRawSchemaText(val);
    try {
      const parsed = JSON.parse(val);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setRawSchemaError('Schema root must be a JSON object.');
        return;
      }
      setRawSchemaError(null);
      updateDraftConfig({ responseSchema: parsed });
    } catch (err: any) {
      setRawSchemaError(err?.message || 'Invalid JSON syntax.');
    }
  };

  const handleCreateFromConsole = async () => {
    const now = new Date().toISOString();
    const id = `pb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const next: SearchPlaybook = {
      id,
      name: activeConsoleConfig.toolName
        ? `${activeConsoleConfig.toolName.replace(/_/g, ' ')}`
        : 'Console Snapshot Preset',
      description:
        activeConsoleConfig.toolDescription ||
        'Captured from active Grounding Lab console configuration.',
      category: 'Technical',
      config: JSON.parse(JSON.stringify(activeConsoleConfig)),
      createdAt: now,
      updatedAt: now,
    };
    await onSavePlaybook(next);
    setSelectedId(id);
    setDraft(next);
  };

  const handleCreateBlank = async () => {
    const now = new Date().toISOString();
    const id = `pb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const next: SearchPlaybook = {
      id,
      name: 'Untitled Search Playbook',
      description: 'Reusable search configuration with structured output schema.',
      category: 'General',
      config: createDefaultConfig(),
      createdAt: now,
      updatedAt: now,
    };
    await onSavePlaybook(next);
    setSelectedId(id);
    setDraft(next);
  };

  const handleDuplicate = async () => {
    if (!draft) return;
    const now = new Date().toISOString();
    const id = `pb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const copy: SearchPlaybook = {
      ...JSON.parse(JSON.stringify(draft)),
      id,
      name: `${draft.name} (Copy)`,
      createdAt: now,
      updatedAt: now,
    };
    await onSavePlaybook(copy);
    setSelectedId(id);
    setDraft(copy);
  };

  const handleSaveChanges = async () => {
    if (!draft || rawSchemaError || !draft.name.trim()) return;
    setIsSaving(true);
    try {
      const updated: SearchPlaybook = {
        ...draft,
        name: draft.name.trim(),
        updatedAt: new Date().toISOString(),
      };
      await onSavePlaybook(updated);
      setDraft(updated);
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1800);
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportSingle = () => {
    if (!draft) return;
    const blob = new Blob([JSON.stringify(draft, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `playbook_${draft.config.toolName || draft.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDelete = async (id: string) => {
    await onDeletePlaybook(id);
    if (selectedId === id) {
      const remaining = playbooks.filter((p) => p.id !== id);
      setSelectedId(remaining[0]?.id ?? null);
    }
  };

  const isDeepResearch = draft?.config.model === 'deep-research-preview-04-2026';

  return (
    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[340px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
      {/* Left Pane: Saved Playbooks List */}
      <aside className="flex flex-col min-h-0 bg-slate-50/50 dark:bg-slate-900/30">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Playbooks
              </h2>
              <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {playbooks.length} saved presets
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreateBlank}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New
            </button>
          </div>

          <button
            type="button"
            onClick={handleCreateFromConsole}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors whitespace-nowrap"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            Save Active Console Config
          </button>

          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search playbooks or models..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
          </div>

          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  categoryFilter === cat
                    ? 'bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-950'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-800/70">
          {filteredPlaybooks.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              No playbooks match your filter. Click <strong>Save Active Console Config</strong> or{' '}
              <strong>New</strong> to create a reusable search preset.
            </div>
          ) : (
            filteredPlaybooks.map((pb) => {
              const isSelected = pb.id === selectedId;
              const fieldCount = Object.keys(
                (pb.config.responseSchema?.properties as Record<string, unknown>) || {}
              ).length;

              return (
                <div
                  key={pb.id}
                  onClick={() => setSelectedId(pb.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedId(pb.id);
                  }}
                  className={`group p-3.5 cursor-pointer transition-colors space-y-1.5 ${
                    isSelected
                      ? 'bg-white dark:bg-slate-900'
                      : 'hover:bg-white/70 dark:hover:bg-slate-900/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p
                      className={`text-xs font-semibold leading-snug line-clamp-1 ${
                        isSelected
                          ? 'text-blue-700 dark:text-blue-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {pb.name}
                    </p>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onLoadPlaybook(pb.config, false);
                        }}
                        title="Load into Console"
                        className="text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline px-1"
                      >
                        Load
                      </button>
                      <button
                        type="button"
                        aria-label="Delete playbook"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(pb.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {pb.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 leading-snug">
                      {pb.description}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    <span>{pb.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pb.config.model.replace('-preview-04-2026', '')}</span>
                    <span aria-hidden="true">·</span>
                    <span>{pb.config.searchDepth}</span>
                    <span aria-hidden="true">·</span>
                    <span>{fieldCount} fields</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Pane: Playbook Configuration Editor */}
      <div className="flex flex-col min-h-0 bg-white dark:bg-slate-950">
        {!draft ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-8">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Select or create a search playbook
            </p>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-md">
              Save sets of system prompts, model settings, search depth, domain filters, and JSON schemas so you can load and re-run them consistently.
            </p>
          </div>
        ) : (
          <>
            {/* Editor Sticky Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {draft.name || 'Untitled Playbook'}
                </h2>
                <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                  fingerprint {fingerprint} · updated{' '}
                  {new Date(draft.updatedAt).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDuplicate}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Duplicate
                </button>
                <button
                  type="button"
                  onClick={handleExportSingle}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export
                </button>
                <button
                  type="button"
                  disabled={isSaving || Boolean(rawSchemaError) || !draft.name.trim()}
                  onClick={handleSaveChanges}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 dark:text-slate-100 border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 rounded whitespace-nowrap"
                >
                  {justSaved ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Saved
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      {isSaving ? 'Saving...' : 'Save Changes'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  disabled={Boolean(rawSchemaError)}
                  onClick={() => onLoadPlaybook(draft.config, false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 whitespace-nowrap"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  Load into Console
                </button>
                <button
                  type="button"
                  disabled={Boolean(rawSchemaError) || !draft.config.prompt.trim()}
                  onClick={() => onLoadPlaybook(draft.config, true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded whitespace-nowrap"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Load &amp; Run
                </button>
              </div>
            </div>

            {/* Editor Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Metadata Row */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Playbook Name
                  </label>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={(e) => {
                      setJustSaved(false);
                      setDraft({ ...draft, name: e.target.value });
                    }}
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Category
                  </label>
                  <select
                    value={draft.category}
                    onChange={(e) => {
                      setJustSaved(false);
                      setDraft({ ...draft, category: e.target.value });
                    }}
                    className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                  >
                    <option value="Legal">Legal</option>
                    <option value="Technical">Technical</option>
                    <option value="Verification">Verification</option>
                    <option value="Research">Research</option>
                    <option value="General">General</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={draft.description}
                    onChange={(e) => {
                      setJustSaved(false);
                      setDraft({ ...draft, description: e.target.value });
                    }}
                    placeholder="Explain what this playbook standardizes and when an LLM should use it..."
                    className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Tool Identifier
                  </label>
                  <input
                    type="text"
                    value={draft.config.toolName}
                    onChange={(e) =>
                      updateDraftConfig({
                        toolName: e.target.value.replace(/[^a-zA-Z0-9_-]/g, '_'),
                      })
                    }
                    className="w-full px-2.5 py-2 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              {/* Model, Depth & Strategy Settings */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Model, Depth &amp; Grounding Settings
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Model / Agent
                    </label>
                    <select
                      value={draft.config.model}
                      onChange={(e) =>
                        updateDraftConfig({ model: e.target.value as SearchModelId })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    >
                      {SEARCH_MODELS.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Search Depth
                    </label>
                    <select
                      value={draft.config.searchDepth}
                      disabled={isDeepResearch}
                      onChange={(e) =>
                        updateDraftConfig({ searchDepth: e.target.value as SearchDepthMode })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
                    >
                      <option value="single">Single Query</option>
                      <option value="fanout">Multi-Query Fan-Out (3x)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Schema Strategy
                    </label>
                    <select
                      value={draft.config.schemaStrategy}
                      disabled={isDeepResearch || draft.config.searchDepth === 'fanout'}
                      onChange={(e) =>
                        updateDraftConfig({ schemaStrategy: e.target.value as SchemaStrategy })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
                    >
                      <option value="two-stage">Two-Stage (Rich Spans)</option>
                      <option value="native">Native Single-Call JSON</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Thinking Level
                    </label>
                    <select
                      value={draft.config.thinkingLevel}
                      disabled={isDeepResearch}
                      onChange={(e) =>
                        updateDraftConfig({
                          thinkingLevel: e.target.value as ThinkingLevelChoice,
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
                    >
                      <option value="auto">Auto</option>
                      <option value="LOW">LOW</option>
                      <option value="MEDIUM">MEDIUM</option>
                      <option value="HIGH">HIGH</option>
                      <option value="XHIGH">XHIGH</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Recency Window
                    </label>
                    <select
                      value={draft.config.recencyWindow}
                      onChange={(e) =>
                        updateDraftConfig({ recencyWindow: e.target.value as RecencyWindow })
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    >
                      <option value="any">Any time</option>
                      <option value="24h">Past 24 hours</option>
                      <option value="7d">Past 7 days</option>
                      <option value="30d">Past 30 days</option>
                      <option value="1y">Past 12 months</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2 flex flex-wrap items-center gap-5 pt-4">
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.config.enableGoogleSearch}
                        onChange={(e) =>
                          updateDraftConfig({ enableGoogleSearch: e.target.checked })
                        }
                        className="rounded border-slate-300 dark:border-slate-700 text-blue-600"
                      />
                      Google Search
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.config.enableUrlContext}
                        onChange={(e) =>
                          updateDraftConfig({ enableUrlContext: e.target.checked })
                        }
                        className="rounded border-slate-300 dark:border-slate-700 text-blue-600"
                      />
                      URL Context
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.config.strictCitations}
                        onChange={(e) =>
                          updateDraftConfig({ strictCitations: e.target.checked })
                        }
                        className="rounded border-slate-300 dark:border-slate-700 text-blue-600"
                      />
                      Strict Citations Gate
                    </label>
                  </div>
                </div>
              </div>

              {/* System Prompt & Prompt Template */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-4">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  System Prompt &amp; Search Template
                </h3>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    System Instruction
                  </label>
                  <textarea
                    rows={3}
                    value={draft.config.systemInstruction}
                    onChange={(e) =>
                      updateDraftConfig({ systemInstruction: e.target.value })
                    }
                    className="w-full px-3 py-2 text-xs leading-relaxed bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Search Prompt Template (use {'{{variable}}'} placeholders for reusable inputs)
                  </label>
                  <textarea
                    rows={4}
                    value={draft.config.prompt}
                    onChange={(e) => updateDraftConfig({ prompt: e.target.value })}
                    className="w-full px-3 py-2 text-xs leading-relaxed font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Domain Allowlist (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={draft.config.allowedDomains.join(', ')}
                      onChange={(e) =>
                        updateDraftConfig({
                          allowedDomains: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder="arxiv.org, docs.cloud.google.com"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Domain Blocklist (comma-separated)
                    </label>
                    <input
                      type="text"
                      value={draft.config.blockedDomains.join(', ')}
                      onChange={(e) =>
                        updateDraftConfig({
                          blockedDomains: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder="medium.com, quora.com"
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                {/* Seed URLs & Rubric Criteria */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Seed URLs (URL Context)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={newUrlInput}
                        onChange={(e) => setNewUrlInput(e.target.value)}
                        placeholder="https://..."
                        className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = newUrlInput.trim();
                          if (!trimmed) return;
                          updateDraftConfig({
                            enableUrlContext: true,
                            seedUrls: [...draft.config.seedUrls, trimmed].slice(0, 20),
                          });
                          setNewUrlInput('');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900"
                      >
                        Add
                      </button>
                    </div>
                    {draft.config.seedUrls.length > 0 && (
                      <ul className="space-y-1">
                        {draft.config.seedUrls.map((u, idx) => (
                          <li
                            key={`${u}_${idx}`}
                            className="flex items-center justify-between gap-2 text-xs font-mono text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 px-2 py-1 rounded"
                          >
                            <span className="truncate">{u}</span>
                            <button
                              type="button"
                              onClick={() =>
                                updateDraftConfig({
                                  seedUrls: draft.config.seedUrls.filter((_, i) => i !== idx),
                                })
                              }
                              className="text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="space-y-2">
                    <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Consistency Rubric Criteria
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newRubricInput}
                        onChange={(e) => setNewRubricInput(e.target.value)}
                        placeholder="Add verification criterion..."
                        className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = newRubricInput.trim();
                          if (!trimmed) return;
                          updateDraftConfig({
                            rubricCriteria: [...draft.config.rubricCriteria, trimmed],
                          });
                          setNewRubricInput('');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900"
                      >
                        Add
                      </button>
                    </div>
                    {draft.config.rubricCriteria.length > 0 && (
                      <ul className="space-y-1">
                        {draft.config.rubricCriteria.map((rule, idx) => (
                          <li
                            key={idx}
                            className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900 px-2.5 py-1.5 rounded"
                          >
                            <span>{rule}</span>
                            <button
                              type="button"
                              onClick={() =>
                                updateDraftConfig({
                                  rubricCriteria: draft.config.rubricCriteria.filter(
                                    (_, i) => i !== idx
                                  ),
                                })
                              }
                              className="text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>

              {/* Schema Definition Editor */}
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-slate-500" />
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Structured JSON Response Schema
                    </h3>
                  </div>

                  <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
                    <button
                      type="button"
                      onClick={() => setSchemaTab('visual')}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                        schemaTab === 'visual'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Visual Fields
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRawSchemaText(JSON.stringify(draft.config.responseSchema, null, 2));
                        setSchemaTab('raw');
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded ${
                        schemaTab === 'raw'
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Raw JSON
                    </button>
                  </div>
                </div>

                {schemaTab === 'visual' ? (
                  <div className="space-y-2">
                    {fields.map((field, idx) => (
                      <div
                        key={field.id}
                        className="p-2.5 border border-slate-200 dark:border-slate-800 rounded bg-slate-50/50 dark:bg-slate-900/30 space-y-2"
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            value={field.name}
                            onChange={(e) => {
                              const next = [...fields];
                              next[idx] = { ...field, name: e.target.value };
                              updateFields(next);
                            }}
                            className="flex-1 px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100"
                          />
                          <select
                            value={field.type}
                            onChange={(e) => {
                              const next = [...fields];
                              next[idx] = {
                                ...field,
                                type: e.target.value as SchemaFieldDef['type'],
                              };
                              updateFields(next);
                            }}
                            className="px-2 py-1 text-xs font-mono bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200"
                          >
                            <option value="string">string</option>
                            <option value="array">string[]</option>
                            <option value="number">number</option>
                            <option value="boolean">boolean</option>
                            <option value="object">object</option>
                          </select>
                          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400">
                            <input
                              type="checkbox"
                              checked={field.required}
                              onChange={(e) => {
                                const next = [...fields];
                                next[idx] = { ...field, required: e.target.checked };
                                updateFields(next);
                              }}
                            />
                            Req
                          </label>
                          <button
                            type="button"
                            onClick={() => updateFields(fields.filter((_, i) => i !== idx))}
                            className="p-1 text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={field.description}
                          onChange={(e) => {
                            const next = [...fields];
                            next[idx] = { ...field, description: e.target.value };
                            updateFields(next);
                          }}
                          className="w-full px-2 py-1 text-xs bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-300"
                        />
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() =>
                        updateFields([
                          ...fields,
                          {
                            id: `f_${Date.now()}`,
                            name: `field_${fields.length + 1}`,
                            type: 'string',
                            description: 'Extracted value grounded in retrieved sources.',
                            required: false,
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-dashed border-slate-300 dark:border-slate-700 rounded w-full justify-center"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Schema Field
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <textarea
                      rows={10}
                      value={rawSchemaText}
                      onChange={(e) => handleRawSchemaChange(e.target.value)}
                      spellCheck={false}
                      className="w-full p-2.5 text-xs font-mono leading-5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    {rawSchemaError && (
                      <p className="text-xs font-mono text-red-600 dark:text-red-400">
                        {rawSchemaError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

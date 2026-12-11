import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  Moon,
  Play,
  RotateCw,
  Smartphone,
  Sun,
} from 'lucide-react';
import type { ApkLayoutNode } from '../types/workstation';
import { formatAndroidColor } from '../utils/apkLivePreview';

interface ApkLivePreviewPaneProps {
  appLabel: string;
  screenName: string;
  linkedActivity: string | null;
  rootNode: ApkLayoutNode | null;
  nodeCount: number;
  parseError: string | null;
  selectedNodeId: string | null;
  selectedNode: ApkLayoutNode | null;
  availableScreens: { screenName: string; layoutFile: string }[];
  onSelectAndTraceNode: (node: ApkLayoutNode) => void;
  onUpdateNodeAttr: (nodeId: string, attrName: string, attrValue: string) => void;
  onNavigateScreen?: (screenName: string) => void;
}

export const ApkLivePreviewPane: React.FC<ApkLivePreviewPaneProps> = ({
  appLabel,
  screenName,
  linkedActivity,
  rootNode,
  nodeCount,
  parseError,
  selectedNodeId,
  selectedNode,
  availableScreens,
  onSelectAndTraceNode,
  onUpdateNodeAttr,
  onNavigateScreen,
}) => {
  const [interactionMode, setInteractionMode] = useState<'inspect' | 'interactive'>('inspect');
  const [deviceTheme, setDeviceTheme] = useState<'dark' | 'light'>('dark');
  const [landscape, setLandscape] = useState(false);
  const [inputValues, setInputValues] = useState<Record<string, string>>({});
  const [toggleStates, setToggleStates] = useState<Record<string, boolean>>({});
  const [lastActionLog, setLastActionLog] = useState<string | null>(null);

  useEffect(() => {
    setInputValues({});
    setToggleStates({});
    setLastActionLog(null);
  }, [screenName]);

  const isLightPhone = deviceTheme === 'light';

  const handleInteractiveButtonTap = (node: ApkLayoutNode) => {
    const handler = node.onClick || 'programmatic OnClickListener';
    const label = node.text || node.resourceId || node.viewClass;
    setLastActionLog(`Triggered ${handler} from "${label}"`);

    // If handler or resource ID references another decoded screen (e.g. onOpenDiagnosticsClicked -> activity_diagnostics), navigate live
    if (onNavigateScreen) {
      const hintStr = `${node.onClick ?? ''} ${node.resourceId ?? ''} ${node.text ?? ''}`.toLowerCase();
      const targetScreen = availableScreens.find((s) => {
        if (s.screenName === screenName) return false;
        const clean = s.screenName.replace(/^activity_/, '').replace(/_/g, '');
        return clean.length >= 3 && hintStr.includes(clean);
      });
      if (targetScreen) {
        onNavigateScreen(targetScreen.screenName);
      }
    }
  };

  const renderNode = (node: ApkLayoutNode): React.ReactNode => {
    const visibility = node.attributes['android:visibility']?.toLowerCase();
    if (visibility === 'gone') return null;

    const isSelected = selectedNodeId === node.id;
    const isContainer = /Layout|ScrollView|CardView|Coordinator|Fragment|Toolbar/i.test(node.viewClass);
    const customBg = formatAndroidColor(node.background);
    const customFg = formatAndroidColor(node.textColor);
    const isHorizontal = node.orientation?.toLowerCase() === 'horizontal';
    const invisibleClass = visibility === 'invisible' ? 'opacity-20' : '';

    if (isContainer) {
      return (
        <div
          key={node.id}
          style={{
            backgroundColor: customBg,
            color: customFg,
          }}
          className={`rounded-lg border p-3 transition-colors ${invisibleClass} ${
            isSelected
              ? 'border-cyan-400 ring-1 ring-cyan-400/40'
              : isLightPhone
                ? 'border-slate-300/90 bg-slate-50'
                : 'border-slate-700/70 bg-slate-900/70'
          }`}
        >
          {interactionMode === 'inspect' && (
            <button
              type="button"
              onClick={() => onSelectAndTraceNode(node)}
              className={`text-[10px] font-mono mb-2 block text-left truncate max-w-full ${
                isLightPhone ? 'text-slate-500 hover:text-cyan-700' : 'text-slate-400 hover:text-cyan-300'
              }`}
            >
              {node.viewClass} {node.resourceId ? `· ${node.resourceId}` : ''}
            </button>
          )}
          <div className={isHorizontal ? 'flex flex-wrap items-center gap-2.5' : 'space-y-2.5'}>
            {node.children.map((child) => renderNode(child))}
          </div>
        </div>
      );
    }

    if (node.viewClass.includes('Button')) {
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => {
            if (interactionMode === 'interactive') {
              handleInteractiveButtonTap(node);
            } else {
              onSelectAndTraceNode(node);
            }
          }}
          style={{
            backgroundColor: customBg,
            color: customFg,
          }}
          className={`w-full px-3.5 py-2.5 rounded-lg text-left text-xs font-medium transition-all border ${invisibleClass} ${
            isSelected
              ? 'border-cyan-400 ring-2 ring-cyan-400/40'
              : isLightPhone
                ? 'border-slate-300 hover:border-cyan-600'
                : 'border-slate-700/80 hover:border-cyan-500/60'
          } ${
            !customBg
              ? isSelected
                ? 'bg-cyan-500/20 text-cyan-100'
                : isLightPhone
                  ? 'bg-white text-slate-900'
                  : 'bg-slate-800 text-slate-100'
              : ''
          }`}
        >
          <span className="block font-semibold truncate">{node.text || node.resourceId || 'Button'}</span>
          {interactionMode === 'inspect' && (
            <span
              className="block text-[10px] font-mono opacity-75 mt-0.5 truncate"
              style={{ color: customFg }}
            >
              {node.viewClass} · {node.resourceId ?? node.id}
            </span>
          )}
        </button>
      );
    }

    if (node.viewClass.includes('EditText')) {
      if (interactionMode === 'interactive') {
        return (
          <input
            key={node.id}
            type="text"
            aria-label={node.hint || node.resourceId || 'APK input preview'}
            value={inputValues[node.id] ?? node.text ?? ''}
            placeholder={node.hint || 'Text Input'}
            onChange={(e) => setInputValues((prev) => ({ ...prev, [node.id]: e.target.value }))}
            style={{ backgroundColor: customBg, color: customFg }}
            className={`w-full px-3 py-2 rounded-lg text-xs font-mono border ${invisibleClass} ${
              isLightPhone
                ? 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400'
                : 'bg-slate-950 border-slate-700 text-slate-100 placeholder:text-slate-500'
            }`}
          />
        );
      }
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => onSelectAndTraceNode(node)}
          style={{ backgroundColor: customBg, color: customFg }}
          className={`w-full px-3 py-2 rounded-lg text-left text-xs font-mono border transition-colors ${invisibleClass} ${
            isSelected
              ? 'border-cyan-400 ring-1 ring-cyan-400/40'
              : isLightPhone
                ? 'bg-white border-slate-300 text-slate-600 hover:border-cyan-600'
                : 'bg-slate-950 border-slate-700 text-slate-400 hover:border-cyan-500/50'
          }`}
        >
          {node.text || node.hint || 'Text Input'}
        </button>
      );
    }

    if (node.viewClass.includes('Switch') || node.viewClass.includes('CheckBox')) {
      const defaultChecked = node.attributes['android:checked'] === 'true';
      const checked = toggleStates[node.id] ?? defaultChecked;
      return (
        <button
          key={node.id}
          type="button"
          onClick={() => {
            if (interactionMode === 'interactive') {
              setToggleStates((prev) => ({ ...prev, [node.id]: !checked }));
              setLastActionLog(`Toggled ${node.text || node.resourceId || node.viewClass} -> ${!checked ? 'ON' : 'OFF'}`);
            } else {
              onSelectAndTraceNode(node);
            }
          }}
          style={{ backgroundColor: customBg, color: customFg }}
          className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-left text-xs border transition-colors ${invisibleClass} ${
            isSelected
              ? 'border-cyan-400 ring-1 ring-cyan-400/40'
              : isLightPhone
                ? 'bg-white border-slate-300 text-slate-800'
                : 'bg-slate-900 border-slate-700/80 text-slate-200'
          }`}
        >
          <span className="truncate font-medium">{node.text || node.resourceId || node.viewClass}</span>
          <span
            className={`w-8 h-4 rounded-full relative transition-colors shrink-0 ${
              checked ? 'bg-cyan-500' : isLightPhone ? 'bg-slate-300' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                checked ? 'translate-x-4' : 'translate-x-0.5'
              }`}
            />
          </span>
        </button>
      );
    }

    return (
      <button
        key={node.id}
        type="button"
        onClick={() => onSelectAndTraceNode(node)}
        style={{ backgroundColor: customBg, color: customFg }}
        className={`w-full px-2.5 py-2 rounded-md text-left border transition-colors ${invisibleClass} ${
          isSelected
            ? 'border-cyan-400 bg-cyan-500/15'
            : isLightPhone
              ? 'border-transparent hover:border-slate-300 text-slate-900'
              : 'border-transparent hover:border-slate-700 text-slate-100'
        }`}
      >
        <span className="block text-sm font-semibold">{node.text || node.viewClass}</span>
        {interactionMode === 'inspect' && (
          <span className="block text-[10px] font-mono opacity-65">{node.resourceId ?? node.viewClass}</span>
        )}
      </button>
    );
  };

  return (
    <section className="xl:col-span-4 bg-panel border border-slate-800 rounded-xl flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-subtle">
        <div className="flex items-center gap-2 min-w-0">
          <Smartphone className="w-4 h-4 text-cyan-400 shrink-0" />
          <h2 className="text-xs font-semibold text-slate-100 truncate">Live App Preview</h2>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex items-center p-0.5 rounded-md bg-canvas border border-slate-800 text-[11px]">
            <button
              type="button"
              onClick={() => setInteractionMode('inspect')}
              className={`px-2 py-0.5 rounded whitespace-nowrap ${
                interactionMode === 'inspect' ? 'bg-elevated text-cyan-300 font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Inspect
            </button>
            <button
              type="button"
              onClick={() => setInteractionMode('interactive')}
              className={`px-2 py-0.5 rounded inline-flex items-center gap-1 whitespace-nowrap ${
                interactionMode === 'interactive' ? 'bg-elevated text-cyan-300 font-medium' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Play className="w-2.5 h-2.5" />
              Test UI
            </button>
          </div>

          <button
            type="button"
            aria-label={deviceTheme === 'dark' ? 'Switch preview device to light theme' : 'Switch preview device to dark theme'}
            title="Toggle Android preview theme"
            onClick={() => setDeviceTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="p-1.5 rounded-md border border-slate-800 bg-canvas text-slate-300 hover:text-cyan-300"
          >
            {deviceTheme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            aria-label={landscape ? 'Switch to portrait device orientation' : 'Switch to landscape device orientation'}
            title="Rotate preview device"
            onClick={() => setLandscape((l) => !l)}
            className="p-1.5 rounded-md border border-slate-800 bg-canvas text-slate-300 hover:text-cyan-300"
          >
            <RotateCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Sync status bar */}
      <div className="px-4 py-2 border-b border-slate-800/70 bg-canvas/50 flex items-center justify-between gap-2 text-[11px] font-mono">
        {parseError ? (
          <span className="text-amber-400 inline-flex items-center gap-1.5 truncate">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            XML error · showing last valid layout
          </span>
        ) : (
          <span className="text-emerald-400 truncate">
            Live synced · {nodeCount} view{nodeCount === 1 ? '' : 's'}
          </span>
        )}
        <span className="text-slate-500 shrink-0">{screenName}</span>
      </div>

      {/* Phone Canvas */}
      <div className="p-4 flex-1 flex flex-col items-center justify-start gap-4 overflow-y-auto">
        {rootNode ? (
          <div
            data-testid="apk-live-device-frame"
            className={`w-full rounded-2xl border-2 p-3 space-y-3 transition-all ${
              landscape ? 'max-w-[440px]' : 'max-w-[330px]'
            } ${
              isLightPhone
                ? 'bg-white border-slate-300 text-slate-900'
                : 'bg-[#070D19] border-slate-700/80 text-slate-100'
            }`}
          >
            {/* Simulated Android Status & App Bar */}
            <div
              className={`flex items-center justify-between text-[10px] font-mono px-1 border-b pb-2 ${
                isLightPhone ? 'border-slate-200 text-slate-600' : 'border-slate-800 text-slate-400'
              }`}
            >
              <span className="font-semibold truncate">{appLabel}</span>
              <span className="shrink-0">{linkedActivity?.split('.').pop() || 'XML Layout'}</span>
            </div>

            {renderNode(rootNode)}
          </div>
        ) : (
          <p className="text-xs text-slate-500 py-8">No decoded XML layouts found in this APK.</p>
        )}

        {interactionMode === 'interactive' && lastActionLog && (
          <div className="w-full px-3 py-2 rounded-lg bg-canvas border border-cyan-500/40 text-xs font-mono text-cyan-300">
            {lastActionLog}
          </div>
        )}

        {/* Quick Live Property Inspector */}
        {selectedNode && interactionMode === 'inspect' && (
          <div className="w-full bg-canvas border border-slate-800 rounded-lg p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-semibold text-slate-100 block truncate">
                  {selectedNode.viewClass}
                </span>
                <span className="font-mono text-[11px] text-slate-400 block truncate">
                  {selectedNode.resourceId ?? selectedNode.id}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onSelectAndTraceNode(selectedNode)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-500 text-slate-950 font-semibold text-[11px] hover:bg-cyan-400 whitespace-nowrap shrink-0"
              >
                <Crosshair className="w-3 h-3" />
                Trace
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-slate-800/80">
              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">android:text</span>
                <input
                  type="text"
                  aria-label="Edit selected element text"
                  value={selectedNode.attributes['android:text'] ?? ''}
                  onChange={(e) => onUpdateNodeAttr(selectedNode.id, 'android:text', e.target.value)}
                  placeholder="Label text..."
                  className="w-full px-2 py-1 rounded bg-panel border border-slate-700 text-xs font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">android:background</span>
                <input
                  type="text"
                  aria-label="Edit selected element background color"
                  value={selectedNode.attributes['android:background'] ?? ''}
                  onChange={(e) => onUpdateNodeAttr(selectedNode.id, 'android:background', e.target.value)}
                  placeholder="#0E7490"
                  className="w-full px-2 py-1 rounded bg-panel border border-slate-700 text-xs font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">android:textColor</span>
                <input
                  type="text"
                  aria-label="Edit selected element text color"
                  value={selectedNode.attributes['android:textColor'] ?? ''}
                  onChange={(e) => onUpdateNodeAttr(selectedNode.id, 'android:textColor', e.target.value)}
                  placeholder="#F8FAFC"
                  className="w-full px-2 py-1 rounded bg-panel border border-slate-700 text-xs font-mono text-slate-100"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-slate-400">android:onClick</span>
                <input
                  type="text"
                  aria-label="Edit selected element onClick handler"
                  value={selectedNode.attributes['android:onClick'] ?? ''}
                  onChange={(e) => onUpdateNodeAttr(selectedNode.id, 'android:onClick', e.target.value)}
                  placeholder="onButtonClicked"
                  className="w-full px-2 py-1 rounded bg-panel border border-slate-700 text-xs font-mono text-slate-100"
                />
              </label>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

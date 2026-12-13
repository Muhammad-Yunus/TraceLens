import React, { useState } from 'react';
import { Cpu, Upload, X, Image as ImageIcon, Layers, ArrowRight, Loader2 } from 'lucide-react';

interface WelcomeModalProps {
  isOpen: boolean;
  canClose: boolean;
  onClose: () => void;
  onLoadCustomPhotos: (params: {
    projectName: string;
    topImageUrl: string;
    bottomImageUrl: string;
    width: number;
    height: number;
    netlistJsonText?: string;
  }) => void;
}

interface PresetBoardExample {
  id: string;
  projectName: string;
  title: string;
  subtitle: string;
  specs: string;
  topImageUrl: string;
  bottomImageUrl: string;
  fallbackWidth: number;
  fallbackHeight: number;
  netlistUrl?: string;
}

const PRESET_EXAMPLES: PresetBoardExample[] = [
  {
    id: 'bietronik-led-indicator',
    projectName: 'Bietronik LED Clip Indicator',
    title: 'Bietronik LED Clip Indicator',
    subtitle: '2-Layer Signal, Clip & Power Indicator',
    specs: '367×786 · THT Diodes, 5551 Transistors, 3× LEDs',
    topImageUrl: '/presets/bietronik-led-top.png',
    bottomImageUrl: '/presets/bietronik-led-bottom.png',
    fallbackWidth: 367,
    fallbackHeight: 786,
  },
  {
    id: 'unisa-multi-sensor',
    projectName: 'UniSA Multi-Sensor Interface',
    title: 'UniSA Multi-Sensor Interface',
    subtitle: 'Dual-Sided Analog Sensor & Carrier PCB',
    specs: '3510×2160 · 42 Parts, 21 Nets, 63 Wires · Pre-traced',
    topImageUrl: '/presets/unisa-sensor-top.jpeg',
    bottomImageUrl: '/presets/unisa-sensor-bottom.jpeg',
    fallbackWidth: 3510,
    fallbackHeight: 2160,
    netlistUrl: '/presets/unisa-sensor-netlist.json',
  },
];

function readImageFile(file: File): Promise<{ url: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      const img = new Image();
      img.onload = () => {
        resolve({ url, width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => reject(new Error('Failed to decode image file'));
      img.src = url;
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

function probeImageUrl(
  url: string,
  fallbackWidth: number,
  fallbackHeight: number
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || fallbackWidth,
        height: img.naturalHeight || fallbackHeight,
      });
    };
    img.onerror = () => reject(new Error(`Failed to load preset image: ${url}`));
    img.src = url;
  });
}

export const WelcomeModal: React.FC<WelcomeModalProps> = ({
  isOpen,
  canClose,
  onClose,
  onLoadCustomPhotos,
}) => {
  const [projectName, setProjectName] = useState('Custom PCB Rev 1.0');
  const [topImg, setTopImg] = useState<{ url: string; width: number; height: number } | null>(null);
  const [bottomImg, setBottomImg] = useState<{ url: string; width: number; height: number } | null>(null);
  const [loadingPresetId, setLoadingPresetId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>,
    side: 'top' | 'bottom'
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const decoded = await readImageFile(file);
      if (side === 'top') setTopImg(decoded);
      else setBottomImg(decoded);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load image');
    }
  };

  const handleCreateCustom = () => {
    if (!topImg) {
      setErrorMsg('Please upload at least the Top PCB photo.');
      return;
    }
    onLoadCustomPhotos({
      projectName: projectName.trim() || 'Untitled PCB Project',
      topImageUrl: topImg.url,
      bottomImageUrl: bottomImg ? bottomImg.url : topImg.url,
      width: topImg.width,
      height: topImg.height,
    });
  };

  const handleSelectPreset = async (preset: PresetBoardExample) => {
    setErrorMsg(null);
    setLoadingPresetId(preset.id);
    try {
      const [dims, netlistJsonText] = await Promise.all([
        probeImageUrl(
          preset.topImageUrl,
          preset.fallbackWidth,
          preset.fallbackHeight
        ),
        preset.netlistUrl
          ? fetch(preset.netlistUrl).then(async (res) => {
              if (!res.ok) {
                throw new Error(`Failed to load preset netlist (${res.status})`);
              }
              return res.text();
            })
          : Promise.resolve(undefined),
      ]);
      onLoadCustomPhotos({
        projectName: preset.projectName,
        topImageUrl: preset.topImageUrl,
        bottomImageUrl: preset.bottomImageUrl,
        width: dims.width,
        height: dims.height,
        netlistJsonText,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load preset example');
    } finally {
      setLoadingPresetId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#E6ECF7]/75 dark:bg-[#070A10]/85 backdrop-blur-sm flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-3xl max-h-[92vh] flex flex-col bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded-xl shadow-2xl shadow-slate-300/40 dark:shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E7F2] dark:border-[#1F2937] flex items-center justify-between bg-[#FAFBFD] dark:bg-[#111827] shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 flex items-center justify-center text-[#2E5AAC] dark:text-cyan-400">
              <Cpu className="w-4 h-4" />
            </div>
            <div>
              <h1 className="text-base font-semibold text-[#1E293B] dark:text-slate-100">
                TraceLens AI — PCB Reverse Engineering Workbench
              </h1>
              <p className="text-xs text-[#64748B] dark:text-slate-400">
                Align Top/Bottom PCB photography, identify silicon via AI Vision, trace copper & vias, and export KiCad schematics.
              </p>
            </div>
          </div>

          {canClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937]"
              title="Close launcher"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 bg-white dark:bg-[#111827] overflow-y-auto space-y-5">
          {/* Preset Examples Section */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-mono text-[#64748B] dark:text-slate-400">
                <Layers className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400" />
                <span>PRESET HARDWARE EXAMPLES (TOP &amp; BOTTOM)</span>
              </div>
              <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                Click any board to open immediately
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {PRESET_EXAMPLES.map((preset) => {
                const isLoading = loadingPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={loadingPresetId !== null}
                    onClick={() => {
                      void handleSelectPreset(preset);
                    }}
                    className="group text-left bg-[#F6F8FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#5B8DEF] dark:hover:border-cyan-500/60 rounded-lg p-3.5 flex flex-col justify-between gap-3 transition-all disabled:opacity-60"
                  >
                    <div className="grid grid-cols-2 gap-2 w-full">
                      <div className="relative rounded-md overflow-hidden border border-[#DCE3F0] dark:border-[#1F2937] bg-[#0B0F17] h-28">
                        <img
                          src={preset.topImageUrl}
                          alt={`${preset.title} Top`}
                          className="w-full h-full object-cover object-center group-hover:scale-[1.02] transition-transform duration-200"
                        />
                        <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-950/75 text-[9.5px] font-mono text-cyan-300 border border-cyan-500/30">
                          TOP
                        </span>
                      </div>
                      <div className="relative rounded-md overflow-hidden border border-[#DCE3F0] dark:border-[#1F2937] bg-[#0B0F17] h-28">
                        <img
                          src={preset.bottomImageUrl}
                          alt={`${preset.title} Bottom`}
                          className="w-full h-full object-cover object-center group-hover:scale-[1.02] transition-transform duration-200"
                        />
                        <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-slate-950/75 text-[9.5px] font-mono text-emerald-300 border border-emerald-500/30">
                          BOTTOM
                        </span>
                      </div>
                    </div>

                    <div className="flex items-end justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-sm font-semibold text-[#1E293B] dark:text-slate-100 truncate group-hover:text-[#234EA3] dark:group-hover:text-cyan-300 transition-colors">
                          {preset.title}
                        </div>
                        <div className="text-[11px] text-[#475569] dark:text-slate-400 truncate">
                          {preset.subtitle}
                        </div>
                        <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-500 truncate">
                          {preset.specs}
                        </div>
                      </div>

                      <div className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 text-[11px] font-semibold text-[#234EA3] dark:text-cyan-300">
                        {isLoading ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <>
                            <span>Load</span>
                            <ArrowRight className="w-3 h-3" />
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Hardware Capture Section */}
          <div className="bg-[#F6F8FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg p-4 sm:p-5 flex flex-col justify-between space-y-3.5">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[#64748B] dark:text-slate-400 font-mono">
                  CUSTOM HARDWARE CAPTURE
                </span>
                <span className="text-[11px] text-[#64748B] dark:text-slate-500">
                  PNG / JPG / WebP
                </span>
              </div>
              <h2 className="text-base font-semibold text-[#1E293B] dark:text-slate-100">
                Upload Your Own Top &amp; Bottom Photos
              </h2>

              <div className="space-y-1.5">
                <label className="block text-[11px] text-[#64748B] dark:text-slate-400">
                  Project Name
                </label>
                <input
                  type="text"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  className="w-full px-3 py-1.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs text-[#1E293B] dark:text-slate-200 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="border border-dashed border-[#B9C7E2] dark:border-[#374151] hover:border-[#5B8DEF] dark:hover:border-cyan-500/60 rounded-md p-3 flex flex-col items-center justify-center gap-1.5 cursor-pointer bg-white dark:bg-[#111827]/60 text-center min-h-[92px] transition-colors">
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleFileChange(e, 'top')}
                  />
                  {topImg ? (
                    <>
                      <img
                        src={topImg.url}
                        alt="Top PCB preview"
                        className="h-12 w-full object-cover rounded border border-[#DCE3F0] dark:border-[#1F2937]"
                      />
                      <span className="text-[10px] font-mono text-[#059669] dark:text-emerald-400">
                        Top: {topImg.width}×{topImg.height}
                      </span>
                    </>
                  ) : (
                    <>
                      <ImageIcon className="w-5 h-5 text-[#64748B] dark:text-slate-400" />
                      <span className="text-xs font-medium text-[#334155] dark:text-slate-300">
                        Top Photo
                      </span>
                      <span className="text-[10px] text-[#94A3B8] dark:text-slate-500">
                        Silkscreen &amp; Components
                      </span>
                    </>
                  )}
                </label>

                <label className="border border-dashed border-[#B9C7E2] dark:border-[#374151] hover:border-[#5B8DEF] dark:hover:border-cyan-500/60 rounded-md p-3 flex flex-col items-center justify-center gap-1.5 cursor-pointer bg-white dark:bg-[#111827]/60 text-center min-h-[92px] transition-colors">
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleFileChange(e, 'bottom')}
                  />
                  {bottomImg ? (
                    <>
                      <img
                        src={bottomImg.url}
                        alt="Bottom PCB preview"
                        className="h-12 w-full object-cover rounded border border-[#DCE3F0] dark:border-[#1F2937]"
                      />
                      <span className="text-[10px] font-mono text-[#059669] dark:text-emerald-400">
                        Bottom: {bottomImg.width}×{bottomImg.height}
                      </span>
                    </>
                  ) : (
                    <>
                      <ImageIcon className="w-5 h-5 text-[#64748B] dark:text-slate-400" />
                      <span className="text-xs font-medium text-[#334155] dark:text-slate-300">
                        Bottom Photo
                      </span>
                      <span className="text-[10px] text-[#94A3B8] dark:text-slate-500">
                        Optional / Dual-layer
                      </span>
                    </>
                  )}
                </label>
              </div>

              {errorMsg && (
                <div className="text-xs text-[#BE123C] dark:text-rose-400 font-medium">
                  {errorMsg}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleCreateCustom}
              className="w-full py-2.5 px-4 rounded-md bg-[#EDE9FE] hover:bg-[#DFD8FD] text-[#432B9B] border border-[#CFC4FC] dark:bg-[#1F2937] dark:hover:bg-slate-700 dark:text-slate-100 dark:border-[#374151] font-semibold text-xs flex items-center justify-center gap-2 transition-colors"
            >
              <Upload className="w-4 h-4 text-[#5B45B8] dark:text-cyan-400" />
              <span>Open Custom PCB Project</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowUp, Mic, Plus, X } from 'lucide-react';
import { LiquidButton, LiquidOverlay, useLiquidHover } from './LiquidGlass';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: (text: string) => void;
  onFileSelected: (file: File) => void;
  onOpenVoice: () => void;
  disabled?: boolean;
}

export function Composer({
  value,
  onChange,
  onSend,
  onFileSelected,
  onOpenVoice,
  disabled = false,
}: ComposerProps) {
  const prefersReducedMotion = useReducedMotion();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachmentName, setAttachmentName] = useState<string | undefined>();
  const cardLiquid = useLiquidHover();

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(el.scrollHeight, 120);
    el.style.height = `${Math.max(24, nextHeight)}px`;
  }, [value]);

  const canSend = value.trim().length > 0 && !disabled;

  const handleSubmit = () => {
    if (!canSend) return;
    onSend(value.trim());
    setAttachmentName(undefined);
    if (textareaRef.current) {
      textareaRef.current.style.height = '24px';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setAttachmentName(file.name);
      onFileSelected(file);
    }
    e.target.value = '';
  };

  return (
    <div
      {...cardLiquid.liquidHandlers}
      className="glass-card liquid-interactive overflow-hidden rounded-[26px] p-3.5"
    >
      <LiquidOverlay ripples={cardLiquid.ripples} variant="light" />
      <div className="relative z-10">
        {attachmentName && (
          <div className="mb-2 flex items-center justify-between rounded-full border border-white/80 bg-[#F3E8FF]/70 px-3 py-1 text-[12px] text-[var(--ink)]">
            <span className="truncate">{attachmentName}</span>
            <button
              type="button"
              onClick={() => setAttachmentName(undefined)}
              aria-label="Remove attachment"
              className="ml-2 flex h-4 w-4 items-center justify-center rounded-full text-[var(--muted)] hover:text-[var(--ink)] cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Plan a birthday for 30 people…"
          aria-label="Message Poppy"
          className="w-full resize-none bg-transparent text-[15px] leading-[1.45] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
          style={{ minHeight: '24px', maxHeight: '120px' }}
        />

        <div className="mt-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              accept=".csv,.vcf,text/csv,text/vcard"
              onChange={handleFileChange}
              aria-label="Import guest list from CSV or vCard"
            />
            <motion.button
              type="button"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach file"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              transition={{ duration: 0.15, ease: POPPY_EASE }}
              className="glass-pill flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink)] transition-colors hover:bg-white/90 disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
            </motion.button>

            <motion.button
              type="button"
              disabled={disabled}
              onClick={onOpenVoice}
              aria-label="Open voice assistant"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              transition={{ duration: 0.15, ease: POPPY_EASE }}
              className="glass-pill flex h-9 w-9 items-center justify-center rounded-full text-[var(--ink)] transition-colors hover:bg-white/90 disabled:opacity-45 cursor-pointer"
            >
              <Mic className="h-4 w-4" />
            </motion.button>
          </div>

          <LiquidButton
            type="button"
            variant="dark"
            onClick={handleSubmit}
            disabled={!canSend}
            aria-label="Send message"
            whileTap={prefersReducedMotion || !canSend ? undefined : { scale: 0.94 }}
            transition={{ duration: 0.15, ease: POPPY_EASE }}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--ink)] text-[var(--ink-inverse)] transition-opacity disabled:opacity-35 cursor-pointer"
          >
            <ArrowUp className="h-4 w-4 stroke-[2.2]" />
          </LiquidButton>
        </div>
      </div>
    </div>
  );
}

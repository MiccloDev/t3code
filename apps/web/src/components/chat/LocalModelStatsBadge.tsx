import { useGT } from "gt-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ClockIcon, GaugeIcon, HashIcon } from "lucide-react";
import { type ChatMessage } from "../../types";

interface ParsedLocalStats {
  readonly tokens: number;
  readonly durationSec: number;
  readonly tokensPerSec: number;
  readonly backend?: string;
  readonly exact: boolean;
}

// Matches optional footer emitted by local ai-gateway:
//   `138 tokens · 1.3s · 104.89 t/s · PC`
const GATEWAY_FOOTER_RE =
  /`(\d+)\s+tokens\s*·\s*([\d.]+)s\s*·\s*([\d.]+)\s*t\/s(?:\s*·\s*([^`]+))?`\s*$/;

function parseMessageStats(message: ChatMessage): ParsedLocalStats | null {
  const text = message.text.trim();
  if (!text) return null;

  const match = GATEWAY_FOOTER_RE.exec(text);
  if (match) {
    const tokens = Number(match[1]);
    const durationSec = Number(match[2]);
    const tokensPerSec = Number(match[3]);
    const backend = match[4]?.trim();
    if (Number.isFinite(tokens) && Number.isFinite(durationSec) && Number.isFinite(tokensPerSec)) {
      return {
        tokens,
        durationSec,
        tokensPerSec,
        ...(backend ? { backend } : {}),
        exact: true,
      };
    }
  }

  const startMs = Date.parse(message.createdAt);
  const endMs = Date.parse(message.updatedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  const durationSec = (endMs - startMs) / 1000;
  if (durationSec < 0.05) return null;

  const tokens = Math.max(1, Math.round(text.length / 4));
  return {
    tokens,
    durationSec,
    tokensPerSec: tokens / durationSec,
    exact: false,
  };
}

/**
 * Custom soft-fork badge showing tokens, generation duration, and tok/s
 * in the assistant message footer (kept in its own file for clean upstream rebases).
 */
export function LocalModelStatsBadge({ message }: { readonly message: ChatMessage }) {
  const gt = useGT();
  const stats = parseMessageStats(message);
  if (!stats) return null;

  const prefix = stats.exact ? "" : "~";
  const backend = stats.backend;
  const description = stats.exact
    ? backend
      ? gt`Exact local inference stats (${{ backend }})`
      : gt`Exact local inference stats`
    : gt`Estimated from message length and stream duration`;
  const tokens = prefix + stats.tokens;
  const speed = prefix + stats.tokensPerSec.toFixed(2);
  return (
    <SharedTooltipTrigger
      label={description}
      render={
        <span className="text-muted-foreground inline-flex items-center gap-2.5 text-xs tabular-nums" />
      }
    >
      <span className="inline-flex items-center gap-1">
        <HashIcon className="size-3 opacity-75" />
        {gt`${{ tokens }} tokens`}
      </span>
      <span className="inline-flex items-center gap-1">
        <ClockIcon className="size-3 opacity-75" />
        {stats.durationSec.toFixed(1)}s
      </span>
      <span className="inline-flex items-center gap-1">
        <GaugeIcon className="size-3 opacity-75" />
        {gt`${{ speed }} t/s`}
      </span>
    </SharedTooltipTrigger>
  );
}

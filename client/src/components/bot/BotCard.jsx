import { ArrowUpRight, Bot, Globe2 } from "lucide-react";

export default function BotCard({ bot, onSelect }) {
  const createdAt = new Date(bot.createdAt);
  const hasDate = bot.createdAt && Number.isFinite(createdAt.valueOf());

  return (
    <button
      type="button"
      aria-label={`Open ${bot.botname}`}
      onClick={() => onSelect(bot)}
      className="group flex h-full w-full cursor-pointer flex-col rounded-2xl border border-white/10 bg-[#1a1820] p-5 text-left hover:border-violet-400/60 hover:bg-[#211d2b] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet-300"
    >
      <span className="mb-4 flex w-full items-center justify-between">
        <span className="grid size-10 place-items-center rounded-xl bg-violet-400/12 text-violet-300">
          <Bot size={20} aria-hidden="true" />
        </span>
        <ArrowUpRight size={19} aria-hidden="true" className="text-zinc-400 group-hover:text-violet-200" />
      </span>
      <span className="break-words text-xl font-semibold tracking-tight text-zinc-50">{bot.botname}</span>
      <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
        {bot.bottype && <span>{bot.bottype}</span>}
        {bot.language && (
          <span className="inline-flex items-center gap-1">
            <Globe2 size={13} aria-hidden="true" /> {bot.language}
          </span>
        )}
      </span>
      {bot.description && <span className="mt-3 line-clamp-3 break-words text-sm leading-relaxed text-zinc-300">{bot.description}</span>}
      {hasDate && (
        <span className="mt-auto pt-5 text-xs text-zinc-400">
          Created <time dateTime={createdAt.toISOString()}>{createdAt.toLocaleDateString()}</time>
        </span>
      )}
    </button>
  );
}

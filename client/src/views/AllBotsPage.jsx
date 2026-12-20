import Link from "next/link";
import { Bot, Plus } from "lucide-react";
import BotCard from "../components/bot/BotCard";

const createButton =
  "inline-flex min-h-11 w-fit items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 text-sm font-medium text-white hover:bg-violet-600 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet-300";

export default function AllBotsPage({ bots, onBotSelect }) {
  const hasBots = bots?.length > 0;

  return (
    <section className="min-h-full bg-[#111015] px-5 pb-24 pt-9 text-zinc-50 sm:px-8 md:pl-24">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-white/10 pb-6">
          <div>
            <h1 className="text-4xl font-semibold tracking-tight">Your Bots</h1>
            <p className="mt-2 text-sm text-zinc-400">
              Manage your bots and the knowledge they use.
            </p>
          </div>
          {hasBots && (
            <Link href="/create-bot" className={createButton}>
              <Plus size={17} aria-hidden="true" /> Create bot
            </Link>
          )}
        </header>

        {hasBots ? (
          <ul className="mt-7 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {bots.map((bot) => (
              <li className="min-w-0" key={bot._id}>
                <BotCard bot={bot} onSelect={onBotSelect} />
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-7 grid justify-items-center rounded-2xl border border-dashed border-white/15 bg-white/[.025] px-5 py-14 text-center">
            <Bot size={28} aria-hidden="true" className="mb-4 text-violet-300" />
            <h2 className="text-xl font-semibold">Create your first bot</h2>
            <p className="mb-6 mt-2 max-w-sm text-sm text-zinc-400">
              Give it a name and add the information it should answer from.
            </p>
            <Link href="/create-bot" className={createButton}>
              <Plus size={17} aria-hidden="true" /> Create bot
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

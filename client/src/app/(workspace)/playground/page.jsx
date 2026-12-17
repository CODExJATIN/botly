"use client";

import BotList from "../BotList";
import Playground from "@/views/Playground";

export default function Page() {
  return <BotList>{(bots) => <Playground Bots={bots} />}</BotList>;
}

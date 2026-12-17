"use client";

import { useState } from "react";
import BotList from "../BotList";
import Dashboard from "@/views/Dashboard";
import AllBotsPage from "@/views/AllBotsPage";

export default function Bots() {
  const [selected, select] = useState(null);
  return (
    <BotList>
      {(bots) =>
        selected ? (
          <Dashboard bot={selected} setSelectedBot={select} />
        ) : (
          <AllBotsPage bots={bots} onBotSelect={select} />
        )
      }
    </BotList>
  );
}

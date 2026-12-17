import { useEffect, useState } from "react";
import axios from "axios";

export default function BotList({ children }) {
  const [bots, setBots] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await axios.get(`/frontend-api/getBot`, {
        withCredentials: true,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setBots(response.data.data ?? []);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  if (failed)
    return (
      <div className="p-24" role="alert">
        Couldn’t load bots.{" "}
        <button
          className="underline"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  if (!bots)
    return (
      <p className="p-24" role="status">
        Loading bots…
      </p>
    );
  return children(bots);
}

import { useAuth } from "@clerk/react";
import { useEffect, useState } from "react";
import axios from "axios";

export default function BotList({ children }) {
  const { getToken } = useAuth();
  const [bots, setBots] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const token = await getToken();
      const response = await axios.get(
        `${process.env.NEXT_PUBLIC_BASE_URL}/frontend-api/getBot`,
        {
          headers: { Authorization: `Bearer ${token}` },
          withCredentials: true,
          signal: controller.signal,
        },
      );
      if (!controller.signal.aborted) setBots(response.data.data ?? []);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [getToken, attempt]);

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

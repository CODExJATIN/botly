import { useId } from "react";

const labels = {
  clarify: "Clarification needed",
  abstain: "Insufficient evidence",
  restricted: "Restricted topic",
};
function safeLink(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export default function GroundedReply({ text, meta }) {
  const base = useId();
  if (
    meta?.outcome !== "answer" ||
    !Array.isArray(meta.citations) ||
    !meta.citations.length ||
    !Array.isArray(meta.claims)
  ) {
    return (
      <div className="text-sm">
        {labels[meta?.outcome] && (
          <p className="mb-1 font-semibold">{labels[meta.outcome]}</p>
        )}
        <p className="whitespace-pre-wrap">{text}</p>
      </div>
    );
  }
  const citations = new Map(
    meta.citations.map((source) => [source.number, source]),
  );
  return (
    <div className="space-y-2 text-sm">
      {meta.claims.map(({ text, citations: numbers }, index) => (
        <p className="whitespace-pre-wrap" key={index}>
          {text}{" "}
          {numbers
            .filter((n) => citations.has(n))
            .map((n) => (
              <sup className="ml-1" key={n}>
                <a
                  className="underline"
                  href={"#" + base + "-" + n}
                  aria-label={"Source " + n}
                >
                  [{n}]
                </a>
              </sup>
            ))}
        </p>
      ))}
      <div aria-label="Sources" className="mt-2 border-t border-gray-600 pt-2">
        <p className="font-semibold">Sources</p>
        <ol className="list-decimal space-y-1 pl-5">
          {meta.citations.map(({ number, label, url }) => {
            const link = safeLink(url);
            return (
              <li
                id={base + "-" + number}
                key={number}
                value={number}
                tabIndex={-1}
              >
                {link ? (
                  <a
                    className="underline"
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {label}
                  </a>
                ) : (
                  label
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

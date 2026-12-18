import React, { useId } from "react";

const labels = {
  clarify: "Clarification needed",
  abstain: "Insufficient evidence",
  restricted: "Restricted topic",
};
function safeLink(value) {
  try {
    if (typeof value !== "string") return null;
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
    !Array.isArray(meta.claims) ||
    !Array.isArray(meta.citations) ||
    !meta.citations.length
  ) {
    return (
      <div>
        {labels[meta?.outcome] && (
          <p className="font-semibold">{labels[meta.outcome]}</p>
        )}
        <p className="whitespace-pre-wrap">{text}</p>
      </div>
    );
  }
  const sources = new Map(
    meta.citations.map((source) => [source.number, source]),
  );
  return (
    <div className="space-y-2">
      {meta.claims.map(({ text, citations }, index) => (
        <p key={index}>
          {text}{" "}
          {citations
            .filter((number) => sources.has(number))
            .map((number) => (
              <sup key={number} className="ml-1">
                <a
                  href={"#" + base + "-" + number}
                  aria-label={"Source " + number}
                  className="underline"
                >
                  [{number}]
                </a>
              </sup>
            ))}
        </p>
      ))}
      <div aria-label="Sources" className="border-t pt-2">
        <span className="font-semibold">Sources</span>
        <ol className="list-decimal pl-5">
          {meta.citations.map(({ number, label, url }) => {
            const link = safeLink(url);
            return (
              <li
                id={base + "-" + number}
                value={number}
                key={number}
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

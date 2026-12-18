#!/bin/sh
set -eu
mkdir -p .cache/reranker/onnx
revision=a09144355adeed5f58c8ed011d209bf8ee5a1fec
while read -r hash dest; do
  if ! printf '%s  %s\n' "$hash" "$dest" | sha256sum --status -c -; then
    curl --retry 3 -fsSL "https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2/resolve/$revision/${dest#.cache/reranker/}" -o "$dest"
  fi
done < benchmarks/reranker.sha256
sha256sum -c benchmarks/reranker.sha256

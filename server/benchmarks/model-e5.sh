#!/bin/sh
set -eu
mkdir -p .cache/e5/onnx
revision=761b726dd34fb83930e26aab4e9ac3899aa1fa78
while read -r hash dest; do
  if ! printf '%s  %s\n' "$hash" "$dest" | sha256sum --status -c -; then
    curl --retry 3 -fsSL "https://huggingface.co/Xenova/multilingual-e5-small/resolve/$revision/${dest#.cache/e5/}" -o "$dest"
  fi
done < benchmarks/e5.sha256
sha256sum -c benchmarks/e5.sha256

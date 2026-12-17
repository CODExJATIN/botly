#!/bin/sh
set -eu
mkdir -p .cache/minilm/onnx
revision=751bff37182d3f1213fa05d7196b954e230abad9
while read -r hash dest; do
  if ! echo "$hash  $dest" | sha256sum --status -c -; then
    curl --retry 3 -fsSL "https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/$revision/${dest#.cache/minilm/}" -o "$dest"
  fi
done < benchmarks/model.sha256
sha256sum -c benchmarks/model.sha256

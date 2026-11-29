#!/bin/sh
# 检查 todo.txt：每一行都要以「- 」开头。
bad=$(grep -vn '^- ' todo.txt || true)
if [ -n "$bad" ]; then echo "格式不对的行：$bad"; exit 1; fi
echo "todo.txt 格式没问题，共 $(wc -l < todo.txt | tr -d ' ') 条"

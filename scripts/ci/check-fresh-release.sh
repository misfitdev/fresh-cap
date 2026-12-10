#!/usr/bin/env bash
set -euo pipefail

release_sha="$1"

if [[ "$GITHUB_REF" != refs/heads/fresh ]]; then
  if [[ "${ALLOW_FRESH_BUILD_TAG:-false}" != true || "$GITHUB_REF" != refs/tags/fresh-build/* ]]; then
    echo "::error::Select the fresh branch when starting a Fresh Cap release."
    exit 1
  fi
fi

git fetch --no-tags origin \
  +refs/heads/main:refs/remotes/origin/main \
  +refs/heads/fresh:refs/remotes/origin/fresh

if [[ "$release_sha" != "$(git rev-parse origin/fresh)" ]]; then
  echo "::error::The fresh branch changed. Start a new release from its current tip."
  exit 1
fi

if ! git merge-base --is-ancestor origin/main "$release_sha" ||
  [[ -n "$(git rev-list --max-count=1 --merges "origin/main..$release_sha")" ]]; then
  echo "::error::Rebase fresh onto the current origin/main, push fresh with --force-with-lease, and start a new release."
  exit 1
fi

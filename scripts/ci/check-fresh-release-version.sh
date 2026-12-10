#!/usr/bin/env bash
set -euo pipefail

version="$1"
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "::error::Use the exact upstream Cap release version."
  exit 1
fi

source_version="$(awk -F '"' '/^version = "/ { print $2; exit }' apps/desktop-gpui/Cargo.toml)"
if [[ "$version" != "$source_version" ]]; then
  echo "::error::The requested version $version does not match the desktop source version $source_version."
  exit 1
fi

tag="cap-v$version"
if ! published_tag="$(gh api "repos/CapSoftware/Cap/releases/tags/$tag" \
  --jq 'select(.draft == false and .prerelease == false and .published_at != null) | .tag_name')" ||
  [[ "$published_tag" != "$tag" ]]; then
  echo "::error::CapSoftware/Cap must publish stable release $tag first."
  exit 1
fi

git fetch --no-tags https://github.com/CapSoftware/Cap.git "refs/tags/$tag"
if ! git merge-base --is-ancestor 'FETCH_HEAD^{commit}' HEAD; then
  echo "::error::The Fresh Cap source does not include upstream release $tag."
  exit 1
fi

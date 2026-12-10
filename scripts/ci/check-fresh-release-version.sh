#!/usr/bin/env bash
set -euo pipefail

version="$1"
number='(0|[1-9][0-9]*)'
base_pattern="$number\.$number\.$number"
source_version="$(awk -F '"' '/^version = "/ { print $2; exit }' apps/desktop-gpui/Cargo.toml)"

if [[ "$version" =~ ^($base_pattern)-preview\.([1-9][0-9]*)$ ]]; then
  base_version="${BASH_REMATCH[1]}"
  upstream_tag="$(gh api repos/CapSoftware/Cap/releases/latest --jq .tag_name)"
  if [[ ! "$upstream_tag" =~ ^cap-v$base_pattern$ ]]; then
    echo "::error::Could not identify the latest stable upstream Cap version."
    exit 1
  fi
  preview_base="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.$((BASH_REMATCH[3] + 1))"
  if [[ "$base_version" != "$preview_base" || "$preview_base" != "$source_version" ]]; then
    echo "::error::The preview must use the next upstream patch ($preview_base) and match the desktop source ($source_version)."
    exit 1
  fi
  exit 0
fi

if [[ ! "$version" =~ ^$base_pattern$ ]]; then
  echo "::error::Use an upstream stable version or a next-patch preview version such as 0.6.4-preview.1."
  exit 1
fi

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

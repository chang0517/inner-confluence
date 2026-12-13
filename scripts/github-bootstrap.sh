#!/usr/bin/env bash
# docs/project/backlog.json 을 기준으로 GitHub 라벨·마일스톤·이슈를 생성한다 (이미 있으면 건너뜀).
# 사용: gh auth login 후  ./scripts/github-bootstrap.sh [owner/repo]
set -euo pipefail
REPO="${1:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
FILE="$(dirname "$0")/../docs/project/backlog.json"
command -v jq >/dev/null || { echo "jq 가 필요합니다"; exit 1; }

echo "== 라벨"
jq -c '.labels[]' "$FILE" | while read -r l; do
  gh label create "$(jq -r .name <<<"$l")" --color "$(jq -r .color <<<"$l")" --repo "$REPO" --force >/dev/null
done

echo "== 마일스톤"
existing_ms=$(gh api "repos/$REPO/milestones?state=all&per_page=100" -q '.[].title')
jq -c '.milestones[]' "$FILE" | while read -r m; do
  title=$(jq -r .title <<<"$m"); due=$(jq -r .due <<<"$m")
  grep -qxF "$title" <<<"$existing_ms" && continue
  if [ "$due" != "null" ]; then
    gh api "repos/$REPO/milestones" -f title="$title" -f due_on="${due}T23:59:59Z" >/dev/null
  else
    gh api "repos/$REPO/milestones" -f title="$title" >/dev/null
  fi
  echo "  + $title"
done

echo "== 이슈"
existing=$(gh issue list --repo "$REPO" --state all --limit 1000 --json title -q '.[].title')
jq -c '.issues[]' "$FILE" | while read -r i; do
  title=$(jq -r .title <<<"$i")
  grep -qxF "$title" <<<"$existing" && { echo "  = $title"; continue; }
  type="type:feature"; [ "$(jq -r .epic <<<"$i")" = "migration" ] && type="type:chore"
  gh issue create --repo "$REPO" --title "$title" --body "$(jq -r .body <<<"$i")" \
    --milestone "$(jq -r .milestone <<<"$i")" \
    --label "epic:$(jq -r .epic <<<"$i"),priority:$(jq -r .priority <<<"$i"),$type" >/dev/null
  echo "  + $title"
done
echo "완료: https://github.com/$REPO/issues"

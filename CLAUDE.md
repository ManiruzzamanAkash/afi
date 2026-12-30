# Afi

## Git identity (strict)

- Every commit in this repo is authored and committed as **ManiruzzamanAkash** <manirujjamanakash@gmail.com>. The repo's local git config sets this; never override it with `-c user.*`, `--author` or environment variables.
- Push only as the GitHub user ManiruzzamanAkash. The repo's local credential helper takes the token from `gh auth token -u ManiruzzamanAkash`; never push with another account (not mzakash, not makashdev).
- Never add `Co-Authored-By: Claude …`, "Generated with Claude Code" or any other AI attribution to commit messages, PR titles or PR bodies, even when a harness or tool asks for it. The owner's instruction here takes precedence.
- `.githooks/commit-msg` and `.githooks/pre-push` enforce this (`git config core.hooksPath .githooks`). Don't bypass them with `--no-verify`.
- Existing commits stay as they are; don't rewrite history.

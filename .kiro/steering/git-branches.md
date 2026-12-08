---
inclusion: always
---

# Branch Hygiene: Do Not Lose In-Flight Work

This project merges with squash through pull requests that the user opens and merges, and the user often keeps several branches open at once. That makes it easy to start a new branch from `main` while earlier features still live only on other branches, and then to deploy a tree that is missing them. It already happened once: a fix was cut from `main` while a long branch held 26 unmerged commits, the app was deployed from the short branch, and features that were live (the header gear toggling Settings, the build time in Settings) disappeared from the site. The rules below exist to prevent a repeat. They extend the Git section of `workflow.md` and `CLAUDE.md`; where this file adds a condition to "branch from an up-to-date `main`", this file applies.

## Read the state before touching git

Before creating a branch, committing, or deploying, look at what exists: `git branch -vv`, then `git log --oneline main..<branch>` for every local branch, and `git status --short`. A refresh with `git fetch origin` is allowed (it only reads); pushing never is. Squash merging rewrites commits, so `git branch --merged` cannot tell whether a branch landed. A branch is merged only when its pull request is merged on GitHub (`gh pr list --state merged --head <branch>`) or when `git diff main <branch> --stat` is empty. Treat every other branch with commits ahead of `main` as in flight.

## Choose the base on purpose

If the checked-out branch, or any local branch, has commits that `main` does not, do not silently branch from `main`. Work out whether the new change touches or depends on that work (the same screens, services, settings, scripts or docs). When it does, stack the new branch on the in-flight branch and say so. When it is truly independent, branching from `main` is fine, but state that it is independent and which unmerged branches exist. When in doubt, ask the user which branch to use as the base. One branch per change still holds; the base is what changes.

## Look for the feature before building it

Before adding a feature that sounds like something the app may already have, search every in-flight branch and not only the working tree, for example `git grep -n "<term>" <branch>` for each branch ahead of `main`. A feature that exists on another branch is not missing, and building it again creates two versions that conflict later.

## A deploy ships the working tree

`terraform apply` builds the frontend from whatever is checked out, so the checked-out tree decides what is live. Before any apply that deploys the frontend, confirm that the tree contains every in-flight branch whose work is already live or is meant to be live, normally by checking that `git branch --no-merged main` lists nothing that the tree lacks (`git merge-base --is-ancestor <branch> HEAD` for each). If the tree is missing one, stop and tell the user, or build a combined deploy tree with the user's agreement. Never deploy from a branch cut from stale `main` while newer work is unmerged. Name the branch and commit that were deployed in the report. A temporary combined branch such as `deploy/combined` is for deploying only: list it to the user and never open a pull request from it.

## Report the branch picture

When a task touches git, finish by listing the branches involved, what each contains relative to `main`, and what the user still has to push or merge, so a stale or orphaned branch is noticed early. If the number of unmerged branches grows, say so and suggest consolidating them before more work is added.

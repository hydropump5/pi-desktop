import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { stable, versions } from './version.mjs';

export function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

// Only create a local tag. Pushing that one ref is deliberately a separate action.
export function tagLocal() {
  const tag = `v${versions().desktop}`;
  assert.equal(git('branch', '--show-current'), 'main', 'Switch to main first');
  assert.equal(git('status', '--porcelain'), '', 'Commit or stash your changes first');
  assert.equal(git('tag', '--list', tag), '', `${tag} already exists locally`);
  const head = git('rev-parse', 'HEAD');
  const remote = git('ls-remote', '--refs', 'origin', 'refs/heads/main', `refs/tags/${tag}`);
  assert.equal(remote, `${head}\trefs/heads/main`, `HEAD must match origin/main and ${tag} must not exist remotely`);
  git('tag', '-a', tag, head, '-m', `Pi Desktop ${tag}`);
  return { tag, head };
}

export function checkTag({ tag, version, eventSha, head, main, ref, annotation, expectedObject }) {
  assert.ok(stable.test(version) && tag === `v${version}`, 'Tag must match the stable desktop version');
  assert.equal(head, main, 'The release commit must be the current main HEAD');
  assert.equal(ref.type, 'tag', 'An annotated tag is required');
  assert.equal(annotation.tag, tag, 'Annotation name differs from tag');
  assert.equal(annotation.object.type, 'commit', 'Tag must point directly to a commit');
  assert.equal(annotation.object.sha, head, 'Tag does not point to main HEAD');
  assert.ok(eventSha === head || eventSha === ref.sha, 'Push does not match this commit or tag object');
  if (expectedObject !== undefined) assert.equal(ref.sha, expectedObject, 'Tag changed during release');
}

if (import.meta.main) {
  const { tag, head } = tagLocal();
  console.log(`Created ${tag} locally at ${head}. To start the release build: git push --no-follow-tags origin refs/tags/${tag}`);
}

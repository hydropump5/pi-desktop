const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const { parse } = require('yaml');

const root = join(__dirname, '..', '.github');
const load = path => parse(readFileSync(join(root, path), 'utf8'));
const workflows = Object.fromEntries(readdirSync(join(root, 'workflows'))
  .filter(file => /\.ya?ml$/.test(file)).map(file => [file, load(`workflows/${file}`)]));
const readOnly = { contents: 'read' };
const trusted = {
  'release.yml/draft': { contents: 'write' },
  'release.yml/provenance': { contents: 'read', 'id-token': 'write', attestations: 'write' },
};

test('only the draft and public attestation jobs have elevated permissions', () => {
  const pins = new Map();
  for (const [file, workflow] of Object.entries(workflows)) {
    assert.deepEqual(workflow.permissions, readOnly);
    assert.ok(!Object.hasOwn(workflow.on, 'pull_request_target'));
    assert.doesNotMatch(JSON.stringify(workflow), /self-hosted|continue-on-error/);
    const copy = structuredClone(workflow);
    if (file === 'release.yml') {
      const signer = copy.jobs.sign.steps.filter(s => s.name === 'Sign only the Windows installer');
      assert.equal(signer.length, 1);
      assert.deepEqual(signer[0].env, {
        TAURI_SIGNING_PRIVATE_KEY: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}',
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}',
      });
      delete signer[0].env;
    }
    assert.doesNotMatch(JSON.stringify(copy), /\bsecrets\b/i);
    for (const [id, job] of Object.entries(workflow.jobs)) {
      // Environment approval is scoped to refs, not a workflow or job identity.
      if (file !== 'release.yml' || id !== 'sign') {
        assert.equal(job.environment, undefined, `${file}/${id} must not request a deployment environment`);
      }
      const expected = trusted[`${file}/${id}`] ?? readOnly;
      assert.deepEqual(job.permissions ?? workflow.permissions, expected, `${file}/${id}`);
      if (job.uses) {
        assert.ok(['./.github/workflows/distribute.yml', './.github/workflows/security.yml'].includes(job.uses));
        assert.equal(job.secrets, undefined);
      }
      for (const step of job.steps ?? []) {
        if (!step.uses) continue;
        assert.match(step.uses, /^actions\/(checkout|setup-node|upload-artifact|download-artifact|attest)@[a-f0-9]{40}$/);
        const [action, sha] = step.uses.split('@');
        if (pins.has(action)) assert.equal(pins.get(action), sha);
        pins.set(action, sha);
        if (action === 'actions/checkout') assert.equal(step.with['persist-credentials'], false);
        if (action === 'actions/setup-node') {
          assert.equal(step.with['package-manager-cache'], false);
          assert.equal(step.with.cache, undefined);
        }
        if (action === 'actions/download-artifact') assert.equal(step.with['digest-mismatch'], 'error');
      }
    }
  }
});

test('source review runs in checks and release smoke gates distribution uploads', () => {
  assert.ok(workflows['check.yml'].jobs.check.steps.some(s => s.run === 'node packaging/licenses.mjs --check-source'));
  const steps = workflows['distribute.yml'].jobs.build.steps;
  const smoke = steps.findIndex(s => s.run?.includes("npm run runtime:smoke -- ${{ inputs.commit && '--release' || '' }}"));
  assert.ok(smoke >= 0 && smoke < steps.findIndex(s => s.uses?.startsWith('actions/upload-artifact@')));
  assert.equal(steps[smoke].if, undefined);
  assert.equal(steps[smoke]['continue-on-error'], undefined);
  assert.ok(workflows['release.yml'].jobs.build.with.commit);
});

test('untrusted checks never stage artifacts; new tags require validation and a security scan', () => {
  for (const file of ['check.yml', 'security.yml']) {
    const workflow = workflows[file];
    assert.deepEqual(workflow.on.pull_request.branches, ['main']);
    assert.doesNotMatch(JSON.stringify(workflow), /upload-artifact|download-artifact|github\.token|release\.mjs|distribute\.yml/);
  }
  assert.deepEqual(Object.keys(workflows['distribute.yml'].on).sort(), ['workflow_call', 'workflow_dispatch']);
  const { on, jobs } = workflows['release.yml'];
  assert.deepEqual(on, { push: { tags: ['v[0-9]+.[0-9]+.[0-9]+'] } });
  assert.match(jobs.validate.if, /github\.event\.created && !github\.event\.deleted && !github\.event\.forced/);
  assert.equal(jobs.security.needs, 'validate');
  assert.equal(jobs.security.uses, './.github/workflows/security.yml');
  assert.deepEqual(jobs.build.needs, ['validate', 'security']);
  assert.deepEqual(jobs.draft.needs, ['validate', 'build', 'sign']);
  assert.equal(jobs.provenance.needs, 'draft');
  assert.equal(jobs.provenance.if, "github.event.repository.visibility == 'public'");
  assert.doesNotMatch(JSON.stringify(jobs.provenance), /checkout|github\.token|npm |node /);
  assert.doesNotMatch(JSON.stringify(jobs.draft), /npm (ci|install|run)|cargo |id-token/);
  const scan = workflows['security.yml'].jobs.audit.steps.map(s => s.run).join('\n');
  assert.match(scan, /sha256sum --check/);
  assert.match(scan, /gitleaks git .*--redact=100/);
  assert.match(scan, /cargo-audit audit .*Cargo\.lock/);
  assert.match(scan, /npm audit .*--audit-level=high/);
  assert.match(scan, /audit\.mjs" npm report\.json "\$status"/);
  assert.match(scan, /audit\.mjs" rust rust-audit\.json/);
  assert.match(scan, /audit\.mjs upstream/);
});

test('Windows signing is isolated, gated and verified before draft assembly', () => {
  const { sign, draft, provenance } = workflows['release.yml'].jobs;
  assert.deepEqual(sign.needs, ['validate', 'build']);
  assert.equal(sign.environment, 'updater-signing');
  assert.equal(sign['runs-on'], 'ubuntu-24.04');
  assert.match(sign.if, /github\.repository == 'hydropump5\/pi-desktop'/);
  assert.doesNotMatch(JSON.stringify(sign), /checkout|npm |npx |upload-artifact|contents: write/);
  const [download, prepare, signer, verify] = sign.steps;
  assert.equal(sign.steps.length, 4);
  assert.match(download.uses, /^actions\/download-artifact@/);
  assert.equal(download.with.name, 'pi-desktop-windows-x64-${{ github.run_number }}');
  assert.equal(workflows['distribute.yml'].jobs.build.steps.at(-1).with.overwrite, '${{ !inputs.commit }}');
  assert.equal(prepare.env.EXPECTED_SHA256, '${{ needs.build.outputs.windows_sha256 }}');
  assert.match(prepare.run, /sha256sum -c approved\.sha256/);
  assert.match(prepare.run, /tauri-cli-v2\.13\.1/);
  assert.equal(prepare.run.match(/[a-f0-9]{64}  \w+\.tgz' \| sha256sum -c -/g).length, 2);
  assert.match(signer.run, /cargo-tauri signer sign --app-version "\$version"/);
  assert.match(verify.run, /minisign -V -H -Q/);
  assert.match(verify.run, /version:"\$version"/);
  assert.equal(verify.env.PUBLIC_KEY, '${{ needs.validate.outputs.public_key }}');
  assert.equal(draft.steps.at(-1).env.WINDOWS_SIGNATURE, '${{ needs.sign.outputs.signature }}');
  assert.equal(draft.steps.at(-1).env.WINDOWS_SHA256, '${{ needs.sign.outputs.windows_sha256 }}');
  assert.match(provenance.steps[0].run, /-eq 5/);
});

test('admin contribution bypass never applies to main history or tags', () => {
  const template = (name, target, ref, bypass = []) => {
    const data = JSON.parse(readFileSync(join(root, 'rulesets', `${name}.json`), 'utf8'));
    assert.equal(data.enforcement, 'disabled');
    assert.equal(data.target, target);
    assert.deepEqual(data.conditions.ref_name, { include: [ref], exclude: [] });
    assert.deepEqual(data.bypass_actors, bypass);
    return Object.fromEntries(data.rules.map(rule => [rule.type, rule.parameters]));
  };
  const history = template('main-history', 'branch', 'refs/heads/main');
  assert.deepEqual(Object.keys(history).sort(), ['deletion', 'non_fast_forward', 'required_linear_history']);
  const main = template('main', 'branch', 'refs/heads/main', [
    { actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'always' },
  ]);
  assert.deepEqual(Object.keys(main).sort(), ['pull_request', 'required_status_checks']);
  assert.deepEqual(main.pull_request.allowed_merge_methods, ['squash']);
  assert.equal(main.required_status_checks.strict_required_status_checks_policy, true);
  assert.deepEqual(main.required_status_checks.required_status_checks.map(c => c.context).sort(), ['audit', 'check (ubuntu-22.04)']);
  assert.deepEqual(Object.keys(template('release-creators', 'tag', 'refs/tags/v*')), ['creation']);
  assert.deepEqual(Object.keys(template('release-tags', 'tag', 'refs/tags/v*')).sort(), ['deletion', 'update']);
});

test('weekly dependency proposals cover the workflow, npm and Rust roots', () => {
  const config = load('dependabot.yml');
  assert.equal(config.version, 2);
  assert.deepEqual(config.updates.map(item => {
    assert.equal(item.schedule.interval, 'weekly');
    return [item['package-ecosystem'], item.directory];
  }).sort(), [['cargo', '/src-tauri'], ['github-actions', '/'], ['npm', '/']]);
});

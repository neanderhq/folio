"""Keep maintained recipe examples usable without model-generated metadata.

These focused checks catch example drift; the publisher's static validator is
authoritative. Run from any directory with PyYAML 6.0.3 installed.
"""
import json
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]


class DeploymentExamplesTests(unittest.TestCase):
    def test_installed_database_recipe(self):
        recipe = yaml.safe_load((ROOT / '.neander/compose.yaml').read_text())
        metadata = recipe['x-neander']
        self.assertEqual(metadata['migration'], 'nextjs-drizzle')
        self.assertEqual(next(item for item in metadata['environment'] if item['name']=='DATABASE_URL'), {'service': 'web', 'name': 'DATABASE_URL',
                                                    'required': True, 'source': 'provisioned', 'provider': 'Neon'})
        self.assertEqual(metadata['managed_services'], {'web':['auth','email']})
        origin=next(item for item in metadata['environment'] if item['name']=='FOLIO_APP_URL')
        self.assertEqual(origin['binding'],'public_origin')
        self.assertTrue(origin['required'])
        account_links = next(item for item in metadata['environment'] if item['name']=='NEANDER_AUTH_ACCOUNT_LINK_URL')
        self.assertEqual(account_links, {'service':'web','name':'NEANDER_AUTH_ACCOUNT_LINK_URL', 'required':False, 'source':'provisioned','provider':'IdentityPlatform'})
        optional = [item for item in metadata['environment'] if item['name'] not in ('DATABASE_URL','FOLIO_APP_URL','NEANDER_AUTH_ACCOUNT_LINK_URL','NEANDER_AUTH_CREDENTIAL_MODE')]
        self.assertEqual({item['name'] for item in optional}, {'FOLIO_GOOGLE_CLIENT_ID', 'FOLIO_GOOGLE_CLIENT_SECRET', 'FOLIO_GOOGLE_REDIRECT_URI', 'FOLIO_MAIL_ENCRYPTION_KEY'})
        for item in optional:
            self.assertEqual(item['source'], 'user')
            self.assertIs(item['provider'], None)
            self.assertIs(item['required'], False)
        self.assertEqual(metadata['ingress']['root_probe'], '/api/health')
        self.assertEqual(metadata['ingress']['startup_probe'], '/ready')
        self.assertEqual(metadata['probes'], [{'path': '/ready', 'success_status_range': '2xx'}])
        self.assertTrue((ROOT / '.neander/migrate.mjs').is_file())
        self.assertTrue(list((ROOT / 'drizzle').glob('*.sql')))

    def test_gallery_fixture_matches_template_order(self):
        manifest = yaml.safe_load((ROOT / '.neander/template.yaml').read_text())
        frames = json.loads((ROOT / 'scripts/support/gallery-captures.json').read_text())
        package = json.loads((ROOT / 'package.json').read_text())
        journey = (ROOT / 'scripts/check-selected-features-ui.ts').read_text()

        self.assertEqual(manifest['id'], 'attio')
        self.assertEqual(manifest['thumbnail'], '.neander/screenshots/cover.png')
        self.assertEqual(package['scripts']['gallery'], 'tsx scripts/gallery.ts')
        self.assertEqual([f".neander/screenshots/{frame['file']}" for frame in frames],
                         [manifest['thumbnail'], *manifest['screenshots']])
        self.assertEqual(len({frame['file'] for frame in frames}), 8)
        self.assertEqual(len({frame['capture'] for frame in frames}), 8)
        self.assertEqual([(frame['width'], frame['height']) for frame in frames],
                         [(1440, 960)] * 5 + [(375, 812)] * 3)
        for frame in frames:
            self.assertRegex(frame['file'], r'^[A-Za-z0-9_-]+[.]png$')
            self.assertIn(f"snap('{frame['capture']}')", journey)

    def test_database_and_auth_recipes_declare_complete_requirements(self):
        examples = list((ROOT / '.neander/blocks').glob('*/.neander/compose.yaml.example'))
        self.assertEqual(len(examples), 2)
        for path in examples:
            with self.subTest(block=path.parent.parent.name):
                recipe = yaml.safe_load(path.read_text())
                metadata = recipe['x-neander']
                self.assertIn(metadata['migration'], ('nextjs-drizzle', 'fastapi-alembic'))
                requirements = metadata['environment']
                names = [item['name'] for item in requirements]
                self.assertEqual(len(names), len(set(names)))
                self.assertIn('DATABASE_URL', names)
                for item in requirements:
                    self.assertTrue({'service', 'name', 'required', 'source', 'provider'} <= item.keys())
                    self.assertEqual(item['service'], 'web')
                    self.assertIs(item['required'], True)
                    if item['source'] == 'provisioned':
                        if item['name'] == 'DATABASE_URL':
                            self.assertEqual(item['provider'], 'Neon')
                        else:
                            self.assertEqual(item['provider'], 'Neander')
                            self.assertEqual(item['binding'], 'public_origin')
                    else:
                        self.assertIsNone(item['provider'])
                        self.assertIn(item['source'], ('user', 'generated'))
                        if item['source'] == 'generated':
                            self.assertEqual(item['generator'], 'opaque-random')
                if len(requirements) > 1:
                    self.assertEqual(len(requirements), 5)
                    self.assertEqual(metadata['ingress']['root_probe'], '/api/health')
                    self.assertIn('GOOGLE_CLIENT_ID', names)
                    self.assertIn('GOOGLE_CLIENT_SECRET', names)
                self.assertEqual(recipe['secrets'], {'neander_environment': {'file': '/run/neander/secrets/neander_environment'}})
                self.assertEqual(recipe['services']['web']['secrets'], ['neander_environment'])
                self.assertNotIn('environment', recipe['services']['web'])
                self.assertTrue((ROOT / recipe['services']['web']['build']['dockerfile']).is_file())

    def test_better_auth_uses_cli_schema_then_drizzle_migration(self):
        readme = (ROOT / '.neander/blocks/better-auth/README.md').read_text()
        self.assertIn('pnpm exec auth generate', readme)
        self.assertIn('--config .neander/auth-schema-config.ts', readme)
        self.assertIn('--output server/auth-schema.ts', readme)
        self.assertIn('pnpm exec drizzle-kit generate', readme)
        self.assertIn('Do not use `auth migrate`', readme)
        self.assertIn('node --env-file=.env.local .neander/migrate.mjs', readme)
        checker = (ROOT / '.neander/blocks/better-auth/.neander/check-auth.mjs.example').read_text()
        self.assertIn('runtime verification only', checker)


if __name__ == '__main__':
    unittest.main()

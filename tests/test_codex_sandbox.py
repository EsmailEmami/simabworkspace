import unittest
from unittest.mock import patch
from gui import codex_sandbox as sandbox


class Sandbox(unittest.TestCase):
    @patch.object(sandbox, 'admin')
    @patch.object(sandbox.Path, 'is_file', return_value=True)
    def test_verify(self, exists, admin):
        with patch.object(sandbox, 'probe', return_value=True):
            sandbox.enable()
            admin.assert_not_called()
        with patch.object(sandbox, 'probe', return_value=False):
            with self.assertRaisesRegex(SystemExit, 'still blocked'):
                sandbox.enable()
            admin.assert_called_once_with('/usr/sbin/apparmor_parser', '-r', '/etc/apparmor.d/bwrap')

    @patch.object(sandbox, 'admin')
    @patch.object(sandbox.Path, 'is_file', side_effect=[False, True, False, True])
    @patch.object(sandbox, 'probe', side_effect=[False, True])
    def test_install_and_recheck(self, probe, exists, admin):
        sandbox.enable()
        self.assertEqual(admin.call_count, 3)
        self.assertEqual(probe.call_count, 2)

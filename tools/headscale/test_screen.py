import unittest
from unittest.mock import patch
import screen


class DirectTest(unittest.TestCase):
    def setUp(self):
        self.node = dict(Online=True, Tags=["tag:mini"], CurAddr="192.0.2.1:12345",
                         TailscaleIPs=["fd7a:115c:a1e0::1", "100.64.0.2"], Relay="region")
        self.state = dict(BackendState="Running", Peer={"a": self.node})

    def test_direct(self):
        # Relay is the home region and can be set even for a direct peer.
        ip = screen.target(self.state, True)
        self.assertEqual(ip, "100.64.0.2")
        args = screen.ssh_args(ip, 10245)
        self.assertIn("127.0.0.1:10245:127.0.0.1:5900", args)
        self.assertIn("-oStrictHostKeyChecking=yes", args)
        self.assertEqual(args[-1], ip)
        self.assertNotIn("-J", args)
        self.assertIn("/dev/null", args)

    def test_reject(self):
        for change in [dict(Online=False), dict(CurAddr=""), dict(PeerRelay="other"),
                       dict(Tags=[]), dict(TailscaleIPs=["127.0.0.1"])]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                screen.target(dict(self.state, Peer={"a": dict(self.node, **change)}), True)
        self.state["Peer"]["b"] = self.node
        with self.assertRaises(ValueError):
            screen.target(self.state, True)

    @patch("screen.subprocess.Popen")
    @patch("screen.subprocess.run")
    @patch("screen.resolve", side_effect=["100.64.0.2", ValueError("No direct path")])
    def test_relay_cannot_start_desktop(self, resolve, run, popen):
        with self.assertRaises(ValueError):
            screen.main()
        popen.assert_not_called()
        run.assert_called_once()

    @patch("screen.time.sleep")
    @patch("screen.socket.create_connection")
    @patch("screen.subprocess.Popen")
    @patch("screen.subprocess.run")
    @patch("screen.resolve", side_effect=["100.64.0.2"] * 3 + [ValueError("No direct path")])
    def test_lost_direct_path_closes_active_tunnel(self, resolve, run, popen, connect, sleep):
        tunnel = popen.return_value.__enter__.return_value
        tunnel.poll.return_value = None
        connect.return_value.__enter__.return_value.recv.return_value = b"RFB "
        with self.assertRaisesRegex(ValueError, "No direct path"):
            screen.main()
        self.assertEqual(run.call_args.args[0][:3], ["open", "-a", "Screen Sharing"])
        sleep.assert_called_once_with(3)
        tunnel.terminate.assert_called_once()

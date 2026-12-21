import json
import signal
import subprocess
import unittest
from unittest.mock import Mock, patch, call

import screen


class DirectTest(unittest.TestCase):
    def setUp(self):
        self.node = dict(HostName="mini-a", Online=True, Tags=["tag:mini"],
                         CurAddr="192.0.2.1:12345", Relay="region",
                         TailscaleIPs=["fd7a:115c:a1e0::1", "100.64.0.2"])
        self.state = dict(BackendState="Running", Peer={"a": self.node})

    def test_direct(self):
        # Relay is the home region and can be set even for a direct peer.
        ip, direct = screen.target(self.state, "mini-a")
        self.assertTrue(direct)
        args = screen.ssh_args(["/private/bin/tailscale", "--socket=/tmp/test/ts.sock"], ip, 10245)
        self.assertIn("127.0.0.1:10245:127.0.0.1:5900", args)
        self.assertIn("-oStrictHostKeyChecking=yes", args)
        self.assertIn("-oHostKeyAlias=[localhost]:2222", args)
        self.assertIn("-oProxyCommand=/private/bin/tailscale --socket=/tmp/test/ts.sock nc %h %p", args)
        self.assertEqual(args[-1], "100.64.0.2")
        self.assertNotIn("-J", args)
        self.assertNotIn("u43", args)
        self.assertIn("/dev/null", args)

    def test_reject_wrong_session_or_device(self):
        for change in [dict(Online=False), dict(HostName="mini-b"), dict(Tags=[]),
                       dict(TailscaleIPs=["127.0.0.1"])]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                screen.target(dict(self.state, Peer={"a": dict(self.node, **change)}), "mini-a")
        self.state["Peer"]["b"] = self.node
        with self.assertRaises(ValueError):
            screen.target(self.state, "mini-a")

    def test_relay_is_not_direct(self):
        for change in [dict(CurAddr=""), dict(PeerRelay="other")]:
            self.assertFalse(screen.target(dict(self.state, Peer={"a": dict(self.node, **change)}),
                                           "mini-a")[1])

    @patch("screen.status")
    def test_lost_status_fails_closed_and_ip_change_aborts(self, status):
        status.side_effect = subprocess.TimeoutExpired("status", 4)
        self.assertFalse(screen.direct([], "mini-a", "100.64.0.2"))
        status.side_effect = None
        status.return_value = self.state
        with self.assertRaises(RuntimeError):
            screen.direct([], "mini-a", "100.64.0.3")

    @patch("screen.process")
    @patch("screen.sp.run")
    @patch("screen.direct", return_value=False)
    @patch("screen.discover", return_value="100.64.0.2")
    def test_relay_cannot_start_desktop(self, discover, direct, run, process):
        with self.assertRaises(RuntimeError):
            screen.desktop([], "mini-a", (), False)
        process.assert_not_called()

    @patch("screen.time.sleep")
    def test_pause_resume_same_tunnel(self, sleep):
        tunnel = Mock()
        tunnel.poll.return_value = None
        screen.guard(tunnel, Mock(side_effect=[False, False, True]))
        self.assertEqual(tunnel.send_signal.call_args_list,
                         [call(signal.SIGSTOP), call(signal.SIGCONT)])
        tunnel.terminate.assert_not_called()

    @patch("screen.time.monotonic", side_effect=[0, 1, 15])
    @patch("screen.time.sleep")
    @patch("screen.sp.Popen")
    def test_long_outage_terminates_stopped_process(self, popen, sleep, clock):
        child = popen.return_value
        child.poll.return_value = None
        with self.assertRaises(RuntimeError), screen.process(["ssh"]) as tunnel:
            screen.guard(tunnel, lambda: False)
        child.terminate.assert_called_once()
        self.assertLess(child.method_calls.index(call.terminate()),
                        child.method_calls.index(call.send_signal(signal.SIGCONT)))
        child.wait.assert_called_once()

    @patch("screen.admin")
    def test_error_only_removes_this_session(self, admin):
        admin.side_effect = [json.dumps(dict(id=18, key="test", ephemeral=True, acl_tags=["tag:mini"])),
                             json.dumps([dict(id=11, name="mini-b", tags=["tag:mini"]),
                                         dict(id=15, name="mini-a", tags=["tag:mini"])]), "", ""]
        with self.assertRaises(RuntimeError), screen.ticket("mini", "mini-a") as key:
            self.assertEqual(key, b"test")
            raise RuntimeError("interrupted")
        self.assertEqual(admin.call_args_list[-2:], [
            call("nodes", "delete", "-i", "15", "--force"),
            call("preauthkeys", "delete", "-i", "18", "--force")])

    @patch("screen.attached", side_effect=[True, False, True, False, False])
    @patch("screen.direct", return_value=True)
    @patch("screen.time.sleep")
    @patch("screen.time.monotonic")
    def test_short_login_gap_then_window_close(self, clock, sleep, direct, attached):
        clock.return_value = 1
        sleep.side_effect = lambda _: setattr(clock, "return_value", clock.return_value + 6)
        tunnel = Mock()
        tunnel.poll.return_value = None
        screen.monitor([], "mini-a", "100.64.0.2", tunnel, 5901, ())
        self.assertEqual(attached.call_count, 5)

    @patch("screen.monitor")
    @patch("screen.check_screen", side_effect=[RuntimeError("timeout"), None])
    @patch("screen.process")
    @patch("screen.sp.run")
    @patch("screen.direct", return_value=True)
    @patch("screen.discover", return_value="100.64.0.2")
    def test_handshake_retries_before_opening_one_window(self, discover, direct, run, process,
                                                         handshake, monitor):
        screen.desktop(["tailscale"], "mini-a", (), False)
        self.assertEqual(handshake.call_count, 2)
        self.assertEqual(process.return_value.__exit__.call_count, 4)
        launches = [c.args[0] for c in run.call_args_list if c.args[0][0] == "open"]
        self.assertEqual(launches, [["open", "-na", "Screen Sharing",
                                    f"vnc://127.0.0.1:{handshake.call_args.args[1]}"]])
        monitor.assert_called_once()

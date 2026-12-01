import json
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import antigravity


class AntigravityTests(unittest.TestCase):
    def test_model_is_curated_and_unknown_prefix_rejected(self):
        self.assertTrue(antigravity.is_antigravity("antigravity:gemini-4-neon-medium"))
        self.assertEqual(antigravity.validate_model("antigravity:gemini-4-neon-medium"), "gemini-4-neon-medium")
        self.assertEqual(antigravity.validate_model("antigravity:gemini-4-hydrogen-medium"), "gemini-4-hydrogen-medium")
        for bad in ("antigravity:made-up", "antigravity:gemini-3.8-flash-medium", "gemini-4-neon-medium"):
            with self.assertRaises(ValueError):
                antigravity.validate_model(bad)

    def test_envelope_parsing_uses_terminal_result_and_usage(self):
        response, usage = antigravity._terminal_result([
            {"event": "step_update", "step_update": {"step_type": "agent_response", "text_delta": "partial"}},
            {"event": "result", "result": {"status": "SUCCESS", "response": '{"summary":"ok"}',
             "usage": {"input_tokens": 4, "output_tokens": 2, "thinking_tokens": 1, "cache_read_tokens": 3}}},
        ])
        self.assertEqual(json.loads(response), {"summary": "ok"})
        self.assertEqual(usage["cache_read_tokens"], 3)

    def test_missing_or_failed_terminal_result_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "without a terminal"):
            antigravity._terminal_result([])
        with self.assertRaisesRegex(RuntimeError, "did not complete"):
            antigravity._terminal_result([{"event": "result", "result": {"status": "ERROR"}}])

    def test_quota_errors_are_actionable_and_do_not_expose_cli_payload(self):
        with self.assertRaisesRegex(RuntimeError, "quota or rate limit"):
            antigravity._terminal_result([{"event": "result", "result": {
                "status": "ERROR", "error": "RESOURCE_EXHAUSTED private diagnostic"}}])

    @patch.object(antigravity.os, "uname")
    @patch.object(antigravity.subprocess, "Popen")
    def test_argv_stdin_environment_and_isolation(self, popen, uname):
        uname.return_value.sysname = "Darwin"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "agy"
            exe.write_text("fixture")
            captured = {}
            class Child:
                pid = 123
                returncode = 0
                stdout = io.BytesIO(b'{"event":"result","result":{"status":"SUCCESS","response":"{\\"summary\\":\\"ok\\"}","usage":{}}}\n')
                stderr = io.BytesIO()
                class Input(io.BytesIO):
                    def close(self):
                        captured["data"] = self.getvalue()
                        super().close()
                stdin = Input()
                def wait(self, timeout):
                    captured["timeout"] = timeout
                    return 0
                def poll(self): return 0
            popen.return_value = Child()
            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(exe), "ANTIGRAVITY_TIMEOUT_SECONDS": "30", "ANTHROPIC_API_KEY": "secret", "GEMINI_API_KEY": "secret"}, clear=False):
                response, _ = antigravity._run("gemini-4-hydrogen-medium", "system", "transcript")
            argv, kwargs = popen.call_args
            self.assertEqual(argv[0][argv[0].index("--model") + 1], "gemini-4-hydrogen-medium")
            self.assertEqual(response, '{"summary":"ok"}')
            self.assertIn("/usr/bin/sandbox-exec", argv[0][0])
            self.assertIn("--agent", argv[0])
            self.assertNotIn("ANTHROPIC_API_KEY", kwargs["env"])
            self.assertNotIn("GEMINI_API_KEY", kwargs["env"])
            payload = json.loads(captured["data"].decode())
            self.assertIn("system", payload["message"]["content"])
            self.assertIn("transcript", payload["message"]["content"])
            self.assertTrue(kwargs["start_new_session"])
            self.assertEqual(kwargs["cwd"].name, "workspace")

    def test_provider_yields_subscription_cost_zero(self):
        with patch.object(antigravity, "_run", return_value=('{"summary":"ok"}', {"input_tokens": 10, "output_tokens": 3, "thinking_tokens": 2, "cache_read_tokens": 1})) as run:
            updates = list(antigravity.stream_antigravity("antigravity:gemini-4-hydrogen-medium", "system", "source"))
        self.assertEqual(run.call_args.args[0], "gemini-4-hydrogen-medium")
        self.assertEqual(updates[-1]["cost_usd"], 0.0)
        self.assertEqual(updates[-1]["thinking_tokens"], 2)
        self.assertEqual(updates[-1]["cache_read_tokens"], 1)

    def test_symlinked_cli_uses_real_executable_in_sandbox_and_argv(self):
        with tempfile.TemporaryDirectory() as tmp:
            executable = Path(tmp).resolve() / "antigravity"
            executable.write_text("fixture")
            link = executable.parent / "agy"
            link.symlink_to(executable)
            captured = {}

            def start(argv, **kwargs):
                captured["argv"] = argv
                captured["profile"] = Path(argv[2]).read_text()
                child = unittest.mock.Mock(pid=123, returncode=0)
                child.stdin = io.BytesIO()
                child.stdout = io.BytesIO(b'{"event":"result","result":{"status":"SUCCESS","response":"{}"}}\n')
                child.stderr = io.BytesIO()
                return child

            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(link)}), \
                    patch.object(antigravity.subprocess, "Popen", side_effect=start), \
                    patch.object(antigravity, "_terminate_process_group"):
                antigravity._run(antigravity.MODEL, "system", "source")

            self.assertEqual(captured["argv"][3], str(executable))
            self.assertIn(f'(literal "{executable}")', captured["profile"])
            self.assertNotIn(f'(literal "{link}")', captured["profile"])

    @patch.object(antigravity.os, "killpg")
    @patch.object(antigravity.os, "uname")
    @patch.object(antigravity.subprocess, "Popen")
    def test_timeout_terminates_and_reaps_process_group(self, popen, uname, killpg):
        uname.return_value.sysname = "Darwin"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "agy"
            exe.write_text("fixture")
            class Child:
                pid = 44
                returncode = None
                stdout = io.BytesIO()
                stderr = io.BytesIO()
                stdin = io.BytesIO()
                waits = 0
                def wait(self, timeout):
                    self.waits += 1
                    if self.waits == 1:
                        raise antigravity.subprocess.TimeoutExpired("agy", timeout)
                    self.returncode = 0
                    return 0
                def poll(self): return self.returncode
            child = Child()
            popen.return_value = child
            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(exe)}, clear=False), \
                    patch.object(antigravity, "TIMEOUT", 1):
                with self.assertRaisesRegex(RuntimeError, "timed out"):
                    antigravity._run(antigravity.MODEL, "system", "source")
            self.assertTrue(any(call.args == (44, antigravity.signal.SIGTERM) for call in killpg.call_args_list))
            self.assertTrue(any(call.args == (44, antigravity.signal.SIGKILL) for call in killpg.call_args_list))
            self.assertEqual(child.waits, 2)

    def test_process_group_cleanup_escalates_after_deadline(self):
        calls = []
        def killpg(pid, sig):
            calls.append((pid, sig))
        with patch.object(antigravity.os, 'killpg', side_effect=killpg), \
             patch.object(antigravity.time, 'monotonic', side_effect=[0, 1]), \
             patch.object(antigravity.time, 'sleep'):
            antigravity._terminate_process_group(51, grace=0.5)
        self.assertEqual(calls, [(51, antigravity.signal.SIGTERM), (51, antigravity.signal.SIGKILL)])

    @patch.object(antigravity.os, "uname")
    @patch.object(antigravity.subprocess, "Popen")
    def test_malformed_child_output_is_rejected(self, popen, uname):
        uname.return_value.sysname = "Darwin"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "agy"
            exe.write_text("fixture")
            class Child:
                pid = 123
                returncode = 0
                stdout = io.BytesIO(b"not-json\\n")
                stderr = io.BytesIO()
                stdin = io.BytesIO()
                def wait(self, timeout): return 0
                def poll(self): return 0
            popen.return_value = Child()
            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(exe)}, clear=False), \
                    patch.object(antigravity, "_terminate_process_group"):
                with self.assertRaisesRegex(RuntimeError, "malformed stream JSON"):
                    antigravity._run(antigravity.MODEL, "system", "source")

    @patch.object(antigravity.os, "uname")
    @patch.object(antigravity.subprocess, "Popen")
    def test_stderr_pressure_is_bounded_and_reported(self, popen, uname):
        uname.return_value.sysname = "Darwin"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "agy"
            exe.write_text("fixture")
            class Child:
                pid = 123
                returncode = 0
                stdout = io.BytesIO()
                stderr = io.BytesIO(b"x" * 1024)
                stdin = io.BytesIO()
                def wait(self, timeout): return 0
                def poll(self): return 0
            popen.return_value = Child()
            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(exe)}, clear=False), \
                    patch.object(antigravity, "MAX_OUTPUT", 128):
                with self.assertRaisesRegex(RuntimeError, "output exceeded"):
                    antigravity._run(antigravity.MODEL, "system", "source")


class CliErrorDetailTests(unittest.TestCase):
    SANDBOX = b"sandbox-exec: sandbox_apply: Operation not permitted"

    def detail(self, events: list[dict] | None = None, stderr: bytes = b"", code: int = 71) -> str:
        return antigravity._cli_error_detail(events or [], stderr, code)

    @staticmethod
    def result(**fields) -> list[dict]:
        return [{"event": "result", "result": {"status": "ERROR", **fields}}]

    def test_sandbox_denial_reports_sandbox_message(self):
        self.assertIn("macOS sandbox", self.detail(stderr=self.SANDBOX))

    def test_sandbox_denial_naming_a_model_path_is_still_a_sandbox_problem(self):
        stderr = self.SANDBOX + b" /opt/homebrew/model not found/agy"
        self.assertIn("macOS sandbox", self.detail(stderr=stderr))

    def test_network_and_tls_stderr_reports_network_message(self):
        self.assertIn("reach its service", self.detail(stderr=b"tls: failed to verify certificate", code=1))

    def test_quota_in_terminal_result_reports_quota_message(self):
        self.assertIn("quota or rate limit", self.detail(self.result(error="RESOURCE_EXHAUSTED"), code=1))

    def test_auth_and_keychain_stderr_reports_auth_message(self):
        self.assertIn("authentication failed", self.detail(stderr=b"keychain item unavailable: login required", code=1))

    def test_unavailable_model_in_terminal_result_reports_model_message(self):
        self.assertIn("model is unavailable", self.detail(self.result(error="Model not found: gemini"), code=1))

    def test_unrecognised_terminal_error_keeps_exit_code(self):
        message = self.detail(self.result(error="something odd"))
        self.assertIn("exit 71", message)
        self.assertIn("unclassified", message)

    def test_no_events_and_empty_stderr_reports_missing_result(self):
        message = self.detail(code=1)
        self.assertIn("exit 1", message)
        self.assertIn("without a terminal result", message)

    def test_broad_words_do_not_misclassify(self):
        self.assertNotIn("authentication", self.detail(stderr=b"author: someone"))
        self.assertNotIn("reach its service", self.detail(stderr=b"connection string parsed from config"))
        self.assertNotIn("model is unavailable", self.detail(stderr=b"loading model weights from /tmp/models"))

    def test_raw_diagnostics_never_appear_in_messages(self):
        secrets = ("sk-FAKE-TOKEN-123", "the quick brown fox transcript fragment")
        stderr = f"{secrets[0]} {secrets[1]} Operation not permitted".encode()
        payload = self.result(error=f"RESOURCE_EXHAUSTED {secrets[0]}", message=secrets[1])
        for message in (self.detail(stderr=stderr), self.detail(payload, stderr), self.detail(self.result(error=secrets[1]))):
            for secret in secrets:
                self.assertNotIn(secret, message)
        with self.assertRaises(RuntimeError) as raised:
            antigravity._terminal_result(payload)
        for secret in secrets:
            self.assertNotIn(secret, str(raised.exception))

    @patch.object(antigravity.os, "uname")
    @patch.object(antigravity.subprocess, "Popen")
    def test_run_exit_71_with_sandbox_stderr_raises_sandbox_message(self, popen, uname):
        uname.return_value.sysname = "Darwin"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "agy"
            exe.write_text("fixture")
            class Child:
                pid = 123
                returncode = 71
                stdout = io.BytesIO()
                stderr = io.BytesIO(CliErrorDetailTests.SANDBOX + b" token sk-FAKE-TOKEN-123")
                stdin = io.BytesIO()
                def wait(self, timeout): return 71
                def poll(self): return 71
            popen.return_value = Child()
            with patch.dict(os.environ, {"ANTIGRAVITY_CLI_PATH": str(exe)}, clear=False), \
                    patch.object(antigravity, "_terminate_process_group"):
                with self.assertRaises(RuntimeError) as raised:
                    antigravity._run(antigravity.MODEL, "system", "source")
            self.assertIn("macOS sandbox", str(raised.exception))
            self.assertNotIn("sk-FAKE-TOKEN-123", str(raised.exception))


if __name__ == "__main__":
    unittest.main()

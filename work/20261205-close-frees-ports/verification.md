# Verification: 20261205-close-frees-ports
**Result:** PASS
**Build:** none (no build step) · **Tests:** launcher unittest 21 OK; acceptance 6 OK; finder npm test pass 158, fail 0 · **Lint:** syntax-check.sh no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 Launcher killed, Close stops leftover server/dashboard/gateway, ports free | PASS | test:test_acceptance_20261205_close_frees_ports.py::CloseWithTheLauncherGone.test_ac1_close_stops_the_leftover_server_dashboard_and_gateway_and_frees_the_ports | Real processes on spare ports and a temp data folder; checks real sockets, pids dead, and the usual-port copy untouched |
| AC-2 Launcher running, Close prints "Job Apply is closed." | PASS | test:test_acceptance_20261205_close_frees_ports.py::CloseWithTheLauncherRunning.test_ac2_close_with_the_launcher_running_closes_it_and_frees_the_ports | |
| AC-3 Nothing running: "Job Apply is not running.", exit 0 | PASS | test:test_acceptance_20261205_close_frees_ports.py::CloseWithNothingRunning.test_ac3_close_with_nothing_running_says_not_running_and_exits_0 | |
| AC-4 SIGTERM-ignoring process is forced off | PASS | test:test_acceptance_20261205_close_frees_ports.py::CloseForcesAStubbornProcess.test_ac4_close_forces_off_a_process_that_ignores_the_polite_stop; test:test_acceptance_20261205_close_frees_ports.py::CloseForcesAStubbornProcess.test_ac4_free_ports_forces_a_stubborn_listener_and_reports_it | Test first confirms the stand-in ignores SIGTERM |
| AC-5 Close app with launcher gone answers closing, ports free in 10 s | PASS | test:test_acceptance_20261205_close_frees_ports.py::DashboardCloseWithTheLauncherGone.test_ac5_close_app_on_the_dashboard_frees_all_three_ports_within_10_seconds | Real POST /api/app/close against a real stale-status copy; the button itself was not clicked in a browser (the plan's ui.html change is not screenshot-checked) |
| AC-6 test_launcher and finder npm test pass | PASS | test:test_launcher.py | 21 OK; finder npm test pass 158 fail 0 |

**Notes for the owner:** The owner's real app was on ports 5070, 4173, 8470 (pids 89132 89134 89135) before and after my runs: unchanged. Divergence to know: a dashboard not started by the launcher (no JOB_APPLY_CONFIG) refuses Close app with 409, so it cannot touch the default ports by accident; launcher-started dashboards behave as the spec says. The Windows netstat/taskkill code is untested on this Mac. Live check after merge is still the owner's.

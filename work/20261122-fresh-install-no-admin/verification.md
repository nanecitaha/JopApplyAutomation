# Verification: 20261122-fresh-install-no-admin
**Result:** PASS
**Build:** none (no build step) · **Tests:** acceptance Ran 6 OK; test_launcher Ran 21 OK; gateway.test_gateway Ran 56 OK · **Lint:** syntax-check.sh ran with no errors

| Criterion | Status | Evidence | Notes |
|---|---|---|---|
| AC-1 New empty data folder, name and email given: link 200, key 200, 1 admin | PASS | test:test_acceptance_20261122_fresh_install_no_admin.py::NewInstall.test_ac1_new_install_opens_signed_in_with_name_and_email_given_at_start; test:test_acceptance_20261122_fresh_install_no_admin.py::NewInstall.test_ac1_new_install_asks_for_name_and_email_in_its_window; test:test_acceptance_20261122_fresh_install_no_admin.py::NewInstall.test_ac1_someone_who_only_asked_for_access_is_not_made_the_admin | Starts the real launcher on an empty folder (flags, and typed answers in a pseudo-terminal). Checks link 200, key 200, exactly one approved admin, and a browser shows the dashboard as admin. A pending requester stays pending. |
| AC-2 Existing approved admin: users table unchanged | PASS | test:test_acceptance_20261122_fresh_install_no_admin.py::ExistingInstall.test_ac2_starting_an_install_that_has_an_admin_leaves_its_people_unchanged; test:test_acceptance_20261122_fresh_install_no_admin.py::ExistingInstall.test_ac2_a_second_start_of_a_new_install_adds_no_second_admin; test:test_acceptance_20261122_fresh_install_no_admin.py::ExistingInstall.test_ac2_first_admin_never_adds_a_second_admin | Compares users rows before and after starts, with and without other names given. |

**Notes for the owner:** All six acceptance tests passed when I ran them. The other launcher and gateway tests still pass. I did not run the finder, server or Node suites, since the change only touches launcher.py and server/store.py. A start with no admin and no terminal and no flags now stops with a message, as planned.

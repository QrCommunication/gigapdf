"""Fixtures shared by the API integration tests of this package.

The GED audit modules (``test_ged_*_audit.py``) drive the real application
against a throwaway PostgreSQL through the ``ged`` environment defined in
``ged_audit_env``; it is re-exported here so pytest can resolve it as a
fixture. Nothing else in this package is affected: a conftest only adds
fixtures, and this one defines no hook.
"""

from tests.integration.api.ged_audit_env import ged  # noqa: F401  (pytest fixture)

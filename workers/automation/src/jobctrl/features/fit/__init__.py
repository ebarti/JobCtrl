"""Person qualification and exact approved-wording coverage.

Use :mod:`jobctrl.features.fit.api` for public feature access. Profile remains
the sole owner of candidate facts, wording text and wording approval.
"""

from .domain import draft_decision

__all__ = ["draft_decision"]

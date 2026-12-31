from prepforge_chess.api.deps import member_name
from prepforge_chess.api.models import User
from prepforge_chess.core.text import clean_name


def test_member_without_display_name_is_named_by_email():
    assert member_name("Alice", "a@example.com") == "Alice"
    assert member_name(None, "qa3@example.com") == "qa3"
    assert member_name(None, None) == "Former member"


def test_a_name_holds_only_what_other_people_can_see():
    assert clean_name("Bob\u200b") == clean_name("\u2066Bob\u2069") == clean_name(" B\u200do\u200cb ") == "Bob"
    assert clean_name("\u202eboB") == "boB"
    assert clean_name("\u3164\u2800 ") == ""
    for kept in ("\U0001f468\u200d\U0001f469\u200d\U0001f467", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", "José Capablanca", "王小明"):
        assert clean_name(kept) == kept
    # Whichever way it arrives: sign-up, Google or Settings.
    assert User(display_name="\u202eA\u200b").display_name == "A"
    assert User(display_name="\u200b").display_name is None
    assert len(User(display_name="x" * 300).display_name) == 120

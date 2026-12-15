"""Schema value types."""
import enum

class TeamRole(str, enum.Enum):
    owner = "owner"
    admin = "admin"
    member = "member"

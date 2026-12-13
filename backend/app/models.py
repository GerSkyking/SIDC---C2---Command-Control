"""ORM-Modelle. Marker-Felder spiegeln ATAKmaps (server/app.py: SidcMarkerCreate)."""
from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import JSON

from .db import Base, UuidPk, uuid_str


def now() -> datetime:
    return datetime.now(timezone.utc)


# ─── Identität / Rechte ─────────────────────────────────────────────────────

class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    username: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    # Frei änderbarer Anzeigename; wird anderen Nutzern statt username gezeigt.
    display_name: Mapped[str] = mapped_column(String(64), default="", server_default="")
    password_hash: Mapped[str | None] = mapped_column(String(255))  # None = nur OIDC
    # Von Hand gesetztes Erstellrecht; der Standard kommt zusätzlich aus der Rolle (rights.py).
    can_create_plans: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # True = der Abgleich beim OIDC-Login hat das Konto deaktiviert (Zugangsgruppe fehlte) und darf
    # es wieder aktivieren. Ein Admin, der "aktiv" von Hand setzt, löscht die Markierung (AUTH-R-009).
    deactivated_by_sync: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # True = das Konto des Start-Admins (Notfallzugang, AUTH-R-002/-010). Setzt nur
    # ``ensure_bootstrap_admin`` beim Start; nie aus einem Benutzernamen abgeleitet.
    is_bootstrap: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # Bei Passwortwechsel / "überall abmelden" hochgezählt -> alte Session-Cookies ungültig.
    session_epoch: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    ui_settings: Mapped[dict] = mapped_column(JSON, default=dict)  # Keybinds, Theme … (pro Nutzer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

    groups: Mapped[list["Group"]] = relationship(secondary="group_members", back_populates="members")

    grants: Mapped[list["RoleGrant"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", back_populates="user"
    )

    @property
    def is_admin(self) -> bool:
        return any(g.role in ("admin", "local_admin") for g in self.grants)

    def has_grant(self, role: str, source: str | None = None) -> bool:
        return any(g.role == role and (source is None or g.source == source) for g in self.grants)

    def add_role(self, role: str, source: str = "manual") -> None:
        if not self.has_grant(role, source):
            self.grants.append(RoleGrant(role=role, source=source))

    def remove_role(self, role: str, source: str = "manual") -> None:
        for g in [g for g in self.grants if g.role == role and g.source == source]:
            self.grants.remove(g)

    @property
    def label(self) -> str:
        """Für andere Nutzer sichtbarer Name (Anzeigename, sonst Login-Name)."""
        return self.display_name or self.username


class RoleGrant(Base):
    """Eine Rolle einer Person, je Quelle getrennt: ``manual`` (Verwaltung) und ``oidc``
    (Anmeldung). Die Rolle gilt, solange mindestens eine Quelle sie vergibt."""

    __tablename__ = "role_grants"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[str] = mapped_column(String(16), primary_key=True)
    source: Mapped[str] = mapped_column(String(8), primary_key=True, default="manual")

    user: Mapped[User] = relationship(back_populates="grants")


class OidcIdentity(Base):
    __tablename__ = "oidc_identities"
    __table_args__ = (UniqueConstraint("issuer", "subject", name="uq_oidc_issuer_subject"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    issuer: Mapped[str] = mapped_column(String(255))
    subject: Mapped[str] = mapped_column(String(255))


class OidcLinkCode(Base):
    """Einmaliger Code, mit dem eine Person ihre OIDC-Identität an ein bestehendes Konto hängt
    (AUTH-R-014). Gespeichert wird nur der SHA-256-Hash; der Klartext geht einmal an den Admin."""

    __tablename__ = "oidc_link_codes"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    code_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Group(Base):
    __tablename__ = "groups"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    # Systemgruppe ("public"): enthält implizit jeden Nutzer; nicht umbenenn-/löschbar. Gruppen geben keine Rechte.
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)

    members: Mapped[list[User]] = relationship(secondary="group_members", back_populates="groups")


class GroupMember(Base):
    __tablename__ = "group_members"

    group_id: Mapped[str] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)


class ApiToken(Base):
    """Persönlicher API-Token (z. B. für den lokalen SkyMap-X-Client). Nur der SHA-256-Hash
    wird gespeichert; der Klartext wird genau einmal beim Erstellen angezeigt. Ein Token
    hat einen engen Scope (aktuell nur ``maps:read``) und kommt nie an Pläne heran."""

    __tablename__ = "api_tokens"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    prefix: Mapped[str] = mapped_column(String(16))  # nur zur Anzeige ("sidc_ab12cd…")
    scopes: Mapped[list] = mapped_column(JSON, default=lambda: ["maps:read"])
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


# ─── Karten ─────────────────────────────────────────────────────────────────

class Map(Base):
    __tablename__ = "maps"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)  # slug / Verzeichnisname
    name: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(16), default="importing")  # importing|ready|error
    source_url: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    meta: Mapped[dict] = mapped_column(JSON, default=dict)  # bounds, min/maxzoom …
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    imported_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MapSource(Base):
    """Externe Bezugsquelle für Mappack-ZIPs (aktuell: Gitea-Repo). Admin trägt
    die Repo-URL ein; das Backend listet die ``*.zip`` über die Gitea-API."""

    __tablename__ = "map_sources"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    kind: Mapped[str] = mapped_column(String(16), default="gitea")
    name: Mapped[str] = mapped_column(String(128), default="")
    base_url: Mapped[str] = mapped_column(String(512))   # https://git.jensr.de
    repo: Mapped[str] = mapped_column(String(256))        # owner/name
    subpath: Mapped[str] = mapped_column(String(256), default="")
    ref: Mapped[str] = mapped_column(String(128), default="")  # branch/tag, "" = default
    token: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


# ─── Pläne ──────────────────────────────────────────────────────────────────

class PlanFolder(Base):
    """Ordner zum Gruppieren von Plänen. parent_id NULL = oberste Ebene.
    Organisationsstruktur, für alle angemeldeten Nutzer sichtbar."""

    __tablename__ = "plan_folders"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(128))
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("plan_folders.id", ondelete="SET NULL"), index=True, nullable=True
    )
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    # Ordner im Bereich "Pläne" eines Missionsbau-Projekts (NULL = normale Planliste)
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), index=True, nullable=True
    )
    created_by: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Plan(Base):
    __tablename__ = "plans"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(128))
    map_id: Mapped[str] = mapped_column(ForeignKey("maps.id", ondelete="RESTRICT"), index=True)
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("plan_folders.id", ondelete="SET NULL"), index=True, nullable=True
    )
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True, nullable=True
    )
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    deleted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    h_hour: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # Operationsbeginn (Zeitstrahl)
    released: Mapped[list] = mapped_column(JSON, default=list)  # Freigabe pro Rolle: player, mb, zeus
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    archived_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class Phase(Base):
    """Abschnitt auf dem Zeitstrahl. Jede Phase gehört zu einer Ebene, jedes Objekt zu einer Phase."""

    __tablename__ = "phases"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    plane: Mapped[str] = mapped_column(String(8), default="player")  # Ebene: player|mb|zeus|planning|global
    start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    notes: Mapped[str] = mapped_column(Text, default="")  # Markdown-Notizen zur Phase
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    # Papierkorb: die Phase verschwindet mit allen ihren Objekten, bis sie wiederhergestellt wird.
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    deleted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    # Feste Kopie einer Vererbung (Archiv / gelöschter Ursprung): ID des InheritLink
    copy_of: Mapped[str | None] = mapped_column(String(32))


class Briefing(Base):
    """Briefing (OPORD) eines Plans: eine Liste von Bausteinen je Art (siehe ``rights.BRIEFINGS``)."""

    __tablename__ = "briefings"

    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8), primary_key=True)
    blocks: Mapped[list] = mapped_column(JSON, default=list)
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BriefingTemplate(Base):
    """Selbst gespeicherte Briefing-Vorlage (planübergreifend), je Art unter eigenem Namen."""

    __tablename__ = "briefing_templates"
    __table_args__ = (UniqueConstraint("kind", "name", name="uq_briefing_template_name"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    kind: Mapped[str] = mapped_column(String(8), index=True)
    name: Mapped[str] = mapped_column(String(120))
    blocks: Mapped[list] = mapped_column(JSON, default=list)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class InheritLink(Base):
    """Vererbung: Phase eines anderen Plans erscheint (lebend) in ``plan_id``."""

    __tablename__ = "inherit_links"
    __table_args__ = (UniqueConstraint("plan_id", "source_phase_id", name="uq_inherit_plan_phase"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    source_phase_id: Mapped[str] = mapped_column(ForeignKey("phases.id", ondelete="CASCADE"), index=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")  # False = ruht (Archiv)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class RecentOpen(Base):
    """Zuletzt geöffnete Pläne und erhaltene Links (Dashboard)."""

    __tablename__ = "recent_opens"

    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), primary_key=True)
    share_token: Mapped[str] = mapped_column(String(48), primary_key=True, default="")  # "" = direkt geöffnet
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Layer(Base):
    """Sicht-/Bearbeitungs-Ebene innerhalb eines Plans (z. B. je Platoon).

    group_id gesetzt = nur diese Gruppe (plus Plan-owner/admin) sieht/bearbeitet die Ebene.
    """

    __tablename__ = "layers"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    color: Mapped[int] = mapped_column(Integer, default=-1)
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    group_id: Mapped[str | None] = mapped_column(ForeignKey("groups.id", ondelete="SET NULL"))
    is_default: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Marker(Base):
    __tablename__ = "markers"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    phase_id: Mapped[str | None] = mapped_column(
        ForeignKey("phases.id", ondelete="SET NULL"), index=True
    )  # NULL = global
    layer_id: Mapped[str | None] = mapped_column(
        ForeignKey("layers.id", ondelete="SET NULL"), index=True
    )
    # Weitere Phasen, in denen der Marker ebenfalls erscheint (zusätzlich zu phase_id).
    extra_phase_ids: Mapped[list] = mapped_column(JSON, default=list)
    orbat_node_id: Mapped[str | None] = mapped_column(
        ForeignKey("orbat_nodes.id", ondelete="SET NULL"), index=True
    )
    orbat_strength: Mapped[int] = mapped_column(Integer, default=1)  # Einheiten, die dieser Marker abbildet

    sidc: Mapped[str] = mapped_column(String(64))
    world_x: Mapped[float] = mapped_column(Float)
    world_y: Mapped[float] = mapped_column(Float)
    rotation_degrees: Mapped[int] = mapped_column(Integer, default=-1)  # 8-Richtungen-Pfeil, -1 = stationär
    icon_rotation: Mapped[float] = mapped_column(Float, default=0)       # freie Icon-Drehung (Grad)
    scale: Mapped[float] = mapped_column(Float, default=1.0)             # 0.25–3.0, für alle sichtbar
    unit_text: Mapped[str] = mapped_column(String(255), default="")
    ai_text: Mapped[str] = mapped_column(String(255), default="")
    channel: Mapped[str] = mapped_column(String(64), default="")
    locked: Mapped[bool] = mapped_column(Boolean, default=False)
    timestamp_visible: Mapped[bool] = mapped_column(Boolean, default=True)
    # Phase-Line-/Zeichnen-Ketten (ATAKmaps Doku SIDC-Data-Interface.md 1a)
    linked_group_id: Mapped[int] = mapped_column(Integer, default=-1)
    point_index: Mapped[int] = mapped_column(Integer, default=-1)
    line_color: Mapped[int] = mapped_column(Integer, default=-1)
    line_width: Mapped[float] = mapped_column(Float, default=-1)
    # Eigene Farbe "#rrggbb" ("" = Standard): färbt dunkle Symbolanteile bzw. den Text
    # eines Nur-Text-Markers.
    tint: Mapped[str] = mapped_column(String(9), default="", server_default="")
    # Bereich um den Marker: {"pts": [[lng, lat], ...], "closed": bool, optional color/pattern/strength}
    area: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Zusatzfelder des SIDC-Frameworks, siehe services/marker_extras.py
    extras: Mapped[dict | None] = mapped_column(JSON, default=dict)

    guest_name: Mapped[str | None] = mapped_column(String(32), nullable=True)  # Name eines Gasts (öffentlicher Link)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class Annotation(Base):
    """Frei platzierbares Markdown-Textfeld auf der Karte (wie ein Klebezettel).
    Wird wie Marker per WebSocket synchronisiert."""

    __tablename__ = "annotations"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    phase_id: Mapped[str | None] = mapped_column(ForeignKey("phases.id", ondelete="SET NULL"), index=True)
    extra_phase_ids: Mapped[list | None] = mapped_column(JSON, default=list)  # weitere Phasen (gleiche Ebene)
    world_x: Mapped[float] = mapped_column(Float)
    world_y: Mapped[float] = mapped_column(Float)
    text: Mapped[str] = mapped_column(Text, default="")
    width: Mapped[float] = mapped_column(Float, default=220)
    height: Mapped[float] = mapped_column(Float, default=0)  # 0 = automatisch
    # Zoom-Skalierung: standardmäßig skaliert die Notiz mit der Karte; scale_fixed
    # friert sie auf Bildschirmgröße ein. ref_zoom = Zoom, bei dem width "natürlich" ist.
    scale_fixed: Mapped[bool] = mapped_column(Boolean, default=False)
    ref_zoom: Mapped[float] = mapped_column(Float, default=0)
    # Optionaler Bereich um den Pin: {"pts": [[lng, lat], ...], "closed": bool}; geschlossen = schraffierte Fläche
    area: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Eigene Farbe des Stern-Pins (und seines Bereichs) als "#rrggbb"; leer = Standard (gelb / Missionsbau pink)
    color: Mapped[str] = mapped_column(String(7), default="", server_default="")
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class PlanImage(Base):
    """Bild zu einem Plan (BLOB in der DB). An eine Phase gebunden (bestimmt, wo
    es in der Bild-Sidebar einsortiert wird); die Ebene (Spieler/Missionsbau)
    ergibt sich aus Phase.plane — wie bei Annotation. Kann unabhängig davon
    beliebig oft über ImagePlacement auf der Karte platziert werden (auch
    mehrfach / in unterschiedlichen Phasen)."""

    __tablename__ = "plan_images"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    phase_id: Mapped[str | None] = mapped_column(ForeignKey("phases.id", ondelete="SET NULL"), index=True)
    project_id: Mapped[str | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True, nullable=True
    )
    filename: Mapped[str] = mapped_column(String(255), default="")
    content_type: Mapped[str] = mapped_column(String(32), default="image/png")
    byte_size: Mapped[int] = mapped_column(Integer, default=0)
    natural_w: Mapped[int] = mapped_column(Integer, default=0)
    natural_h: Mapped[int] = mapped_column(Integer, default=0)
    caption: Mapped[str] = mapped_column(Text, default="")  # kurzer Name
    note: Mapped[str] = mapped_column(Text, default="", server_default="")  # längere Notiz (Markdown)
    data: Mapped[bytes] = mapped_column(LargeBinary)
    guest_name: Mapped[str | None] = mapped_column(String(32), nullable=True)  # Name eines Gasts (öffentlicher Link)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class ImagePlacement(Base):
    """Eine Platzierung eines PlanImage auf der Karte. Ein Bild kann beliebig oft
    (auch in mehreren Phasen gleichzeitig) platziert werden — jede Platzierung
    hat ihre eigene Position/Größe/Phase, zieh-/skalierbar wie eine Notiz."""

    __tablename__ = "image_placements"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    image_id: Mapped[str] = mapped_column(ForeignKey("plan_images.id", ondelete="CASCADE"), index=True)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    phase_id: Mapped[str | None] = mapped_column(ForeignKey("phases.id", ondelete="SET NULL"), index=True)
    world_x: Mapped[float] = mapped_column(Float, default=0)
    world_y: Mapped[float] = mapped_column(Float, default=0)
    map_width: Mapped[float] = mapped_column(Float, default=240)
    scale_fixed: Mapped[bool] = mapped_column(Boolean, default=False)
    ref_zoom: Mapped[float] = mapped_column(Float, default=0)
    extra_phase_ids: Mapped[list | None] = mapped_column(JSON, default=list)  # weitere Phasen (gleiche Ebene)
    guest_name: Mapped[str | None] = mapped_column(String(32), nullable=True)  # Name eines Gasts (öffentlicher Link)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class Stroke(Base):
    __tablename__ = "strokes"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    phase_id: Mapped[str | None] = mapped_column(ForeignKey("phases.id", ondelete="SET NULL"), index=True)
    layer_id: Mapped[str | None] = mapped_column(ForeignKey("layers.id", ondelete="SET NULL"), index=True)
    extra_phase_ids: Mapped[list | None] = mapped_column(JSON, default=list)  # weitere Phasen (gleiche Ebene)
    kind: Mapped[str] = mapped_column(String(16), default="freehand")  # freehand | phaseline
    channel: Mapped[str] = mapped_column(String(64), default="")
    points: Mapped[list] = mapped_column(JSON, default=list)           # [[x, y], ...]
    color: Mapped[int] = mapped_column(Integer, default=-1)
    width: Mapped[float] = mapped_column(Float, default=-1)
    # Benannte Fläche: geschlossene Linie (>= 3 Punkte), optional schraffiert gefüllt, mit Namen
    # und SIDC-Symbol (taktische Grafik) am Schwerpunkt.
    closed: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    name: Mapped[str] = mapped_column(String(128), default="", server_default="")
    sidc: Mapped[str] = mapped_column(String(32), default="", server_default="")
    ai_text: Mapped[str] = mapped_column(String(128), default="", server_default="")  # Zusatztext zum Symbol
    fill: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    # Füllung: Muster (diag/vert/horiz/cross/solid) und Stärke in Prozent (Deckkraft der Füllung)
    fill_pattern: Mapped[str] = mapped_column(String(8), default="diag", server_default="diag")
    fill_strength: Mapped[int] = mapped_column(Integer, default=25, server_default="25")
    guest_name: Mapped[str | None] = mapped_column(String(32), nullable=True)  # Name eines Gasts (öffentlicher Link)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class PlanVersion(Base):
    __tablename__ = "plan_versions"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    label: Mapped[str] = mapped_column(String(128), default="")
    snapshot: Mapped[dict] = mapped_column(JSON)  # {markers: [...], strokes: [...]}
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class PublicShare(Base):
    """Öffentlicher Link zu einem Plan (Anmeldung möglich, nicht nötig). Die Rechte werden bei
    jedem Aufruf gegen die aktuellen Rechte des Erstellers gekürzt (rights.link_access)."""

    __tablename__ = "public_shares"

    token: Mapped[str] = mapped_column(String(48), primary_key=True)
    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), index=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    label: Mapped[str] = mapped_column(String(128), default="")
    layers: Mapped[list] = mapped_column(JSON, default=list)      # player, mb, zeus
    phase_ids: Mapped[list] = mapped_column(JSON, default=list)
    all_phases: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")  # auch künftige
    can_write: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    # Ebenen, in denen der Link schreibt; None = Link von früher (dann alle Ebenen, wenn can_write)
    write_layers: Mapped[list | None] = mapped_column(JSON)
    until_archive: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)


class Favorite(Base):
    """Persönliche Marker-Favoriten eines Users (Icon-SIDC + Beschriftung + Defaults)."""

    __tablename__ = "favorites"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    label: Mapped[str] = mapped_column(String(128))
    sidc: Mapped[str] = mapped_column(String(64))
    rotation_degrees: Mapped[int] = mapped_column(Integer, default=-1)
    unit_text: Mapped[str] = mapped_column(String(255), default="")
    ai_text: Mapped[str] = mapped_column(String(255), default="")
    channel: Mapped[str] = mapped_column(String(64), default="")
    is_multipoint: Mapped[bool] = mapped_column(Boolean, default=False)
    max_line_points: Mapped[int] = mapped_column(Integer, default=0)
    tint: Mapped[str] = mapped_column(String(9), default="", server_default="")
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    user_id: Mapped[str | None] = mapped_column(String(32))
    action: Mapped[str] = mapped_column(String(64))
    target_type: Mapped[str | None] = mapped_column(String(32))
    target_id: Mapped[str | None] = mapped_column(String(64))
    detail: Mapped[dict] = mapped_column(JSON, default=dict)


# ─── ORBAT (globale Kräfteübersicht) ────────────────────────────────────────

class Orbat(Base):
    __tablename__ = "orbats"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(128))
    affiliation: Mapped[str] = mapped_column(String(12), default="friend")  # friend|hostile|neutral|unknown
    notes: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class OrbatNode(Base):
    __tablename__ = "orbat_nodes"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    orbat_id: Mapped[str] = mapped_column(ForeignKey("orbats.id", ondelete="CASCADE"), index=True)
    parent_id: Mapped[str | None] = mapped_column(ForeignKey("orbat_nodes.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    sidc: Mapped[str] = mapped_column(String(64), default="")
    qty_planned: Mapped[int] = mapped_column(Integer, default=1)
    qty_current: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(12), default="active")  # active|damaged|destroyed
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    # Freigabe an Spieler (global pro ORBAT)
    rel_visible: Mapped[bool] = mapped_column(Boolean, default=False)
    rel_show_type: Mapped[bool] = mapped_column(Boolean, default=False)
    rel_strength: Mapped[int] = mapped_column(Integer, default=50)  # -1 = verborgen, sonst % von Soll


class OrbatACL(Base):
    __tablename__ = "orbat_acl"
    __table_args__ = (
        UniqueConstraint("orbat_id", "subject_type", "subject_id", name="uq_orbat_acl_subject"),
    )

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    orbat_id: Mapped[str] = mapped_column(ForeignKey("orbats.id", ondelete="CASCADE"), index=True)
    subject_type: Mapped[str] = mapped_column(String(8))   # user|group
    subject_id: Mapped[str] = mapped_column(UuidPk)
    level: Mapped[str] = mapped_column(String(8))          # viewer|editor
    can_place: Mapped[bool] = mapped_column(Boolean, default=True)
    can_move: Mapped[bool] = mapped_column(Boolean, default=True)


class PlanOrbat(Base):
    __tablename__ = "plan_orbats"

    plan_id: Mapped[str] = mapped_column(ForeignKey("plans.id", ondelete="CASCADE"), primary_key=True)
    orbat_id: Mapped[str] = mapped_column(ForeignKey("orbats.id", ondelete="CASCADE"), primary_key=True, index=True)
    added_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


# ─── Missionsbau-Projekte ───────────────────────────────────────────────────

class ProjectFolder(Base):
    """Ordner in der Projektliste (Projekte als Ordnerstruktur). parent_id NULL = oberste Ebene."""

    __tablename__ = "project_folders"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(120))
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("project_folders.id", ondelete="SET NULL"), index=True, nullable=True
    )
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Project(Base):
    __tablename__ = "projects"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("project_folders.id", ondelete="SET NULL"), index=True, nullable=True
    )
    # Missionsstatus: draft | review | test | release
    stage: Mapped[str] = mapped_column(String(8), default="draft", server_default="draft")
    # Token der öffentlichen Feedback-Schnittstelle (secrets.token_urlsafe(30), 40 Zeichen); NULL = aus
    feedback_token: Mapped[str | None] = mapped_column(String(40), unique=True, index=True, nullable=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class ProjectMember(Base):
    __tablename__ = "project_members"

    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True)
    subject_type: Mapped[str] = mapped_column(String(8), primary_key=True)  # 'user' | 'group'
    subject_id: Mapped[str] = mapped_column(UuidPk, primary_key=True)
    role: Mapped[str] = mapped_column(String(8))  # viewer | editor | owner
    # Missionsbau nur in diesem Projekt (und seinen verknüpften Plänen); gibt nur der Projekt-Owner
    is_builder: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")


class ProjectDoc(Base):
    __tablename__ = "project_docs"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    space: Mapped[str] = mapped_column(String(8))  # public | builder
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("project_docs.id", ondelete="CASCADE"), index=True, nullable=True
    )
    kind: Mapped[str] = mapped_column(String(8))  # folder | doc
    name: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text, default="", server_default="")
    # Vorlage/Verzeichnis-Typ (mission|briefing|opord|character|faction|place|scene), "" = ohne
    doc_type: Mapped[str] = mapped_column(String(16), default="", server_default="")
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    byte_size: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class ProjectRef(Base):
    """Verweis-Index: Quelle (doc|task|note|annotation) enthält den Code {{target_type:target_id}}.
    Wird pro Quelle beim Speichern neu aufgebaut (services/refs.py)."""

    __tablename__ = "project_refs"
    __table_args__ = (
        Index("ix_project_refs_source", "source_type", "source_id"),
        Index("ix_project_refs_target", "project_id", "target_type", "target_id"),
    )

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    source_type: Mapped[str] = mapped_column(String(16))
    source_id: Mapped[str] = mapped_column(UuidPk)
    target_type: Mapped[str] = mapped_column(String(16))  # doc|task|plan|note|img|place
    target_id: Mapped[str] = mapped_column(String(300))  # place: "<karte>:<ortsname>"


class ProjectTimelineEntry(Base):
    """Zeitleisten-Index: Überschrift mit Zeitangabe in einer Datei (services/timeline.py)."""

    __tablename__ = "project_timeline"
    __table_args__ = (Index("ix_project_timeline_order", "project_id", "ord_key"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    doc_id: Mapped[str] = mapped_column(ForeignKey("project_docs.id", ondelete="CASCADE"), index=True)
    space: Mapped[str] = mapped_column(String(8))
    ord_key: Mapped[str] = mapped_column(String(24))
    heading: Mapped[str] = mapped_column(String(200), default="", server_default="")
    level: Mapped[int] = mapped_column(Integer, default=2, server_default="2")
    day: Mapped[int | None] = mapped_column(Integer, nullable=True)  # None bei relativen Einträgen
    minutes: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    relative: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")  # Zeilennummer (1-basiert)


class ProjectNote(Base):
    __tablename__ = "project_notes"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text, default="", server_default="")
    color: Mapped[str] = mapped_column(String(8), default="yellow")
    x: Mapped[float] = mapped_column(Float, default=0)
    y: Mapped[float] = mapped_column(Float, default=0)
    w: Mapped[float] = mapped_column(Float, default=220)
    h: Mapped[float] = mapped_column(Float, default=160)
    # Verknüpfungen: Aufgabe / Nutzer, auf die die Notiz verweist
    task_id: Mapped[str | None] = mapped_column(ForeignKey("project_tasks.id", ondelete="SET NULL"), nullable=True)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class ProjectNoteLink(Base):
    """Pfeil zwischen zwei Haftnotizen (Whiteboard): from -> to."""
    __tablename__ = "project_note_links"
    __table_args__ = (UniqueConstraint("from_id", "to_id", name="uq_note_link"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    from_id: Mapped[str] = mapped_column(ForeignKey("project_notes.id", ondelete="CASCADE"), index=True)
    to_id: Mapped[str] = mapped_column(ForeignKey("project_notes.id", ondelete="CASCADE"), index=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class ProjectTask(Base):
    __tablename__ = "project_tasks"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="", server_default="")
    status: Mapped[str] = mapped_column(String(8), default="open")  # open|doing|review|done
    priority: Mapped[str] = mapped_column(String(8), default="normal")  # low|normal|high
    assignee_id: Mapped[str | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), index=True, nullable=True
    )
    due_date: Mapped["date | None"] = mapped_column(Date, nullable=True)
    ordering: Mapped[int] = mapped_column(Integer, default=0)
    plan_id: Mapped[str | None] = mapped_column(ForeignKey("plans.id", ondelete="SET NULL"), nullable=True)
    doc_id: Mapped[str | None] = mapped_column(ForeignKey("project_docs.id", ondelete="SET NULL"), nullable=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjectActivity(Base):
    """Aktivitäts-Feed eines Projekts: wer hat wann was gemacht (Aufgaben, Dateien, Notizen, Mitglieder)."""

    __tablename__ = "project_activity"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), index=True)
    kind: Mapped[str] = mapped_column(String(32))  # z. B. task.create, task.status, doc.update
    target_type: Mapped[str] = mapped_column(String(16))  # task | doc | note | project
    target_id: Mapped[str | None] = mapped_column(String(32), index=True, nullable=True)
    target_title: Mapped[str] = mapped_column(String(200), default="", server_default="")
    space: Mapped[str | None] = mapped_column(String(8), nullable=True)  # 'builder' = nur für Missionsbauer sichtbar
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class TaskComment(Base):
    """Diskussions-Thread einer Aufgabe. `mentions` = beim Speichern aufgelöste @-Erwähnungen."""

    __tablename__ = "task_comments"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    task_id: Mapped[str] = mapped_column(ForeignKey("project_tasks.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    text: Mapped[str] = mapped_column(Text)
    mentions: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjectFeedback(Base):
    """Rückmeldung zum Projekt: intern (Mitglieder) oder extern (öffentliches Formular / API)."""

    __tablename__ = "project_feedback"
    __table_args__ = (Index("ix_project_feedback_status", "project_id", "status"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    text: Mapped[str] = mapped_column(Text, default="", server_default="")
    kind: Mapped[str] = mapped_column(String(8), default="other", server_default="other")  # bug|idea|praise|other
    status: Mapped[str] = mapped_column(String(8), default="new", server_default="new")  # new|doing|done|rejected
    source: Mapped[str] = mapped_column(String(8), default="internal", server_default="internal")  # internal|external
    author_name: Mapped[str] = mapped_column(String(80), default="", server_default="")
    author_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    plan_id: Mapped[str | None] = mapped_column(ForeignKey("plans.id", ondelete="SET NULL"), nullable=True)
    doc_id: Mapped[str | None] = mapped_column(ForeignKey("project_docs.id", ondelete="SET NULL"), nullable=True)
    task_id: Mapped[str | None] = mapped_column(ForeignKey("project_tasks.id", ondelete="SET NULL"), nullable=True)
    note: Mapped[str] = mapped_column(Text, default="", server_default="")  # interne Notiz der Bearbeiter
    handled_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)


class ProjectMilestone(Base):
    __tablename__ = "project_milestones"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(120))
    due_date: Mapped["date | None"] = mapped_column(Date, nullable=True)
    done: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    ordering: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class DocComment(Base):
    """Diskussions-Thread einer Datei (wie TaskComment). `mentions` = beim Speichern aufgelöste @-Erwähnungen."""

    __tablename__ = "doc_comments"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    doc_id: Mapped[str] = mapped_column(ForeignKey("project_docs.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    text: Mapped[str] = mapped_column(Text)
    mentions: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class ProjectDocVersion(Base):
    """Früherer Stand einer Datei (services/doc_versions.py): Name und Inhalt vor einer Änderung."""

    __tablename__ = "project_doc_versions"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    doc_id: Mapped[str] = mapped_column(ForeignKey("project_docs.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[str] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    content: Mapped[str] = mapped_column(Text, default="", server_default="")
    saved_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class Conversation(Base):
    """Chat-Unterhaltung: Direkt (dm), freie Gruppe oder an eine Admin-Gruppe/ein Projekt gebundene Gruppe."""

    __tablename__ = "conversations"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    kind: Mapped[str] = mapped_column(String(8))  # dm | group
    name: Mapped[str] = mapped_column(String(80), default="", server_default="")
    dm_key: Mapped[str | None] = mapped_column(String(70), unique=True, nullable=True)  # "idA:idB" (sortiert)
    source_type: Mapped[str | None] = mapped_column(String(8), nullable=True)  # group | project
    source_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class ConversationMember(Base):
    __tablename__ = "conversation_members"

    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    last_read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    hidden_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Message(Base):
    __tablename__ = "messages"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    text: Mapped[str] = mapped_column(Text)
    mentions: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Herkunft einer von außen (Discord …) eingegangenen Nachricht; NULL = von der Seite.
    origin: Mapped[str | None] = mapped_column(String(16), nullable=True)
    ext_author: Mapped[str] = mapped_column(String(100), default="", server_default="")  # Absender ohne Konto


class Notification(Base):
    """System-Feed: Erwähnungen, Zuweisungen … (Empfänger = user_id). `reply`-Funktion folgt später."""

    __tablename__ = "notifications"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    kind: Mapped[str] = mapped_column(String(16))  # task_mention | chat_mention | assigned | plan_shared | project_added | Opt-in: feedback_new | doc_mention (doc_mention: plan_id = Datei-ID)
    actor_id: Mapped[str | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    title: Mapped[str] = mapped_column(String(200), default="", server_default="")
    text: Mapped[str] = mapped_column(String(300), default="", server_default="")
    project_id: Mapped[str | None] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), nullable=True)
    task_id: Mapped[str | None] = mapped_column(ForeignKey("project_tasks.id", ondelete="CASCADE"), nullable=True)
    conversation_id: Mapped[str | None] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), nullable=True)
    plan_id: Mapped[str | None] = mapped_column(String(32), nullable=True)  # kein FK: der Eintrag überlebt den Plan
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Wann an die externen Kanäle (Discord, Push …) ausgeliefert wurde; NULL = noch offen.
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class NotificationChannel(Base):
    """Externer Zustellkanal eines Nutzers (Discord-Webhook, ntfy, Matrix, Web-Push …).
    `config` enthält die Zugangsdaten; Geheimnisse sind verschlüsselt (siehe services/channels.py)."""

    __tablename__ = "notification_channels"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    type: Mapped[str] = mapped_column(String(16))
    name: Mapped[str] = mapped_column(String(80), default="", server_default="")
    config: Mapped[dict] = mapped_column(JSON, default=dict)
    kinds: Mapped[list] = mapped_column(JSON, default=list)  # leer = alle Benachrichtigungsarten
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    last_ok_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str] = mapped_column(String(300), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BridgeLink(Base):
    """Verbindet eine Unterhaltung mit einem Raum auf einem externen Dienst (Discord-Kanal, Matrix-Raum …)."""

    __tablename__ = "bridge_links"
    __table_args__ = (UniqueConstraint("provider", "external_id", name="uq_bridge_link_ext"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    conversation_id: Mapped[str] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(16))
    external_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BridgeIdentity(Base):
    """Verknüpft ein Konto mit seiner ID auf dem externen Dienst (per Einmal-Code bestätigt)."""

    __tablename__ = "bridge_identities"
    __table_args__ = (
        UniqueConstraint("provider", "external_id", name="uq_bridge_ident_ext"),
        UniqueConstraint("provider", "user_id", name="uq_bridge_ident_user"),
    )

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    provider: Mapped[str] = mapped_column(String(16))
    external_id: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BridgeCode(Base):
    """Einmal-Code, den man im externen Dienst eingibt (`/c2 link CODE`), um Konto oder Raum zu verbinden."""

    __tablename__ = "bridge_codes"

    code: Mapped[str] = mapped_column(String(12), primary_key=True)
    kind: Mapped[str] = mapped_column(String(8))  # user | conv
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    conversation_id: Mapped[str | None] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class BridgeOutbox(Base):
    """Nachrichten von der Seite, die der Brücken-Client (Bot) in den externen Raum schreiben soll."""

    __tablename__ = "bridge_outbox"

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    provider: Mapped[str] = mapped_column(String(16), index=True)
    external_id: Mapped[str] = mapped_column(String(64))
    author: Mapped[str] = mapped_column(String(100), default="")
    text: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(8), default="channel", server_default="channel")  # channel | dm (external_id = Nutzer)
    notification_id: Mapped[str | None] = mapped_column(String(32), nullable=True)  # DM gehört zu dieser Benachrichtigung
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)


class BridgeChannel(Base):
    """Momentaufnahme der Räume, die der Brücken-Client sieht (z. B. alle Discord-Textkanäle des Bots) – für die Auswahl im Admin-Bereich."""

    __tablename__ = "bridge_channels"
    __table_args__ = (UniqueConstraint("provider", "external_id", name="uq_bridge_channel_ext"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    provider: Mapped[str] = mapped_column(String(16))
    external_id: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(120), default="")
    group_id: Mapped[str] = mapped_column(String(64), default="")  # z. B. Discord-Server
    group_name: Mapped[str] = mapped_column(String(120), default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class BridgeDmRef(Base):
    """Merkt sich, welche Benachrichtigung zu welcher Direktnachricht des Bots gehört – damit sich per
    „Antworten“ auf die DM direkt auf die Benachrichtigung antworten lässt."""

    __tablename__ = "bridge_dm_refs"
    __table_args__ = (UniqueConstraint("provider", "message_id", name="uq_bridge_dm_ref"),)

    id: Mapped[str] = mapped_column(UuidPk, primary_key=True, default=uuid_str)
    provider: Mapped[str] = mapped_column(String(16))
    message_id: Mapped[str] = mapped_column(String(32))
    notification_id: Mapped[str] = mapped_column(ForeignKey("notifications.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


# Graphical product design

This private package owns typography, color, focus and common controls for product shells.
A host loads the style entry before its own sheet and chooses the color mode at its root.
Session rendering, localization, consent, navigation and form submission belong to the caller.
Public SDK consumers and terminal users must be able to install their packages without this theme.

Hosted products read workspace code before an SDK build. The same source condition selects
uncompiled style definitions in the external control library. The build resolver and shared
web type configuration select the published controls and matching declarations in that environment.
The server render, first browser paint and later interactions must work without external assets.

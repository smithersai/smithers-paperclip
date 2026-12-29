# @paperclipai/ui

Published static assets for the Paperclip board UI.

## What gets published

The npm package contains the production build under `dist/`. It does not ship the UI source tree or workspace-only dependencies.

## Typical use

Install the package, then serve or copy the built files from `node_modules/@paperclipai/ui/dist`.

## Inline editing

Tab to a title and press Enter or Space to edit it. Enter saves the title and Escape cancels the edit. Both return focus to the title. Tab moves on and saves any change.

Descriptions autosave after 900 ms of inactivity or when focus leaves the editor. To clear a project description, select all its text and press Delete.

Escape discards pending edits and keeps focus in the description. If the mention menu is open, Escape dismisses the menu first. Escape cannot undo a save that has already started.

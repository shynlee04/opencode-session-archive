# Plugin contracts

Read [plugin-shape.md](plugin-shape.md), then [config-key.md](config-key.md).
Commands use installed `dist/` files from the repository root. The main
checkout's tree intentionally stays 2.4.2 to protect the parent-selected
snapshot symlink; verified 2.4.3 packages live in an isolated tree, so point
these checks there for 2.4.3 evidence. Do not substitute the parallel Effect
tree for the Promise seam.

/**
 * No colour from the shell that launched the run: `chalk` reads these when it is first imported and the
 * product reads them on every frame, so a frame would hold escape codes on one machine and none on
 * another. A case about colour sets them itself.
 */
delete process.env.FORCE_COLOR;
delete process.env.NO_COLOR;

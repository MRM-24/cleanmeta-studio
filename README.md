# CleanMeta Studio

A fast, zero-dependency, 100% client-side web app that removes AI-detection and editing provenance metadata from **JPEG, PNG, and WebP** images while keeping authentic camera EXIF details intact.

## Features

- **Smart AI Clean (Default, Lossless)**:
  - Strips **C2PA / Content Credentials** (JPEG `APP11`, PNG `caBX`, WebP `C2PA`).
  - Strips **XMP metadata** (Adobe Firefly, Photoshop, Lightroom, IPTC `DigitalSourceType` tags like `trainedAlgorithmicMedia` and `compositeWithTrainedAlgorithmicMedia`).
  - Strips **IPTC / Photoshop IRB (`APP13`)**, **PNG text chunks** (`tEXt`, `iTXt`, `zTXt`), and **EXIF editing software tags** (`Software`, `ProcessingSoftware`, `HostComputer`, `MakerNote`).
  - **Preserves original camera EXIF** (Camera Make, Model, Lens, Aperture, Shutter Speed, ISO, Focal Length, Date Taken, Orientation) and **ICC Color Profiles** with zero pixel re-compression.
- **Full Metadata Scrub**:
  - Strips all metadata (EXIF, XMP, IPTC, C2PA, GPS, comments), with an optional HTML5 Canvas pixel re-encode mode.
- **Before / After Inspector**:
  - Shows every AI/edit marker removed and every camera EXIF tag preserved, verified directly against the cleaned output file.
- **Batch Processing & ZIP Download**:
  - Drag-and-drop or paste multiple images and download individually or together in a `.zip` archive.
- **100% Private & No File Size Limits**:
  - All binary processing happens locally in your browser—photos never leave your device and never hit Vercel serverless upload limits.

## Local Preview (Optional)

Because ES Modules require an HTTP server, run any static server inside the project folder:

```bash
python3 -m http.server 3000
```

Then open `http://localhost:3000`.

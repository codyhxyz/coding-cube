# Product

## Register

product

## Users

Developers and agent operators working across several concurrent local shell sessions who want spatial orientation without losing direct terminal control.

## Product Purpose

Coding Cube turns six independent local shells into one rotatable workspace. Success means users can identify, focus, and operate any shell as quickly as they would in a conventional terminal multiplexer.

## Why This Exists

Coding Cube is an agent orchestration tool. It gives one person a place to run several agents in parallel, in real terminals, and to keep track of them by where they are.

- **Agents multiplied; the desk did not.** Four agents mean four terminals that look alike. Tabs and stacked windows make you read titles to find one.
- **Operating systems waste spatial memory.** macOS and Windows let windows drift and pile up, so a window's position stops meaning anything. People are good at remembering where things are when things stay put.
- **A face stays put.** Tests are on top today and on top tomorrow. Face numbers never change, even when the cube grows to ten faces.
- **It stays a terminal.** Any agent or command that runs in a shell runs on a face. Nothing is wrapped, summarized, or hidden behind a chat box.
- **You can see that something moved.** Up to three faces are in view at once, so an agent that finishes or stops to ask is noticed while you work on another.
- **VR has the right idea and is arriving slowly.** Placing work around you is what a headset promises. This brings that part to a browser tab, with no hardware.
- **It should be pleasant.** Turning a solid thing in your hands is a nicer way to change context than hunting through tabs.

### What the research supports

- Fixed places help. In Microsoft Research's [Data Mountain](https://www.microsoft.com/en-us/research/publication/data-mountain-using-spatial-memory-for-document-management/) study (1998), people who arranged web pages in a space of their own found them again more quickly than with Internet Explorer 4's Favorites.
- The third dimension by itself does not. [Cockburn and McKenzie](https://doi.org/10.1145/503376.503413) (2002) compared 2D and 3D layouts and found performance fell as dimensions were added.

So the claim is "everything has a place", not "3D is faster". We have not measured whether people code faster with the cube, so do not say that they do.

## Brand Personality

Technical, precise, dimensional. The interface should feel like a serious instrument rather than a themed terminal demo.

## Anti-references

Avoid generic glass dashboards, neon cyberpunk noise, fake terminal output, decorative controls, and motion that slows access to a shell.

## Design Principles

- The first-run demo outranks every operator convenience — see `CLAUDE.md`.
- The terminals are real; visual spectacle never blocks input.
- Spatial position should strengthen session memory.
- Every control must remain legible and conventional.
- Render effects should communicate focus and depth.
- Keep the local-shell trust boundary visible and narrow.

## Accessibility & Inclusion

Target WCAG 2.2 AA contrast and focus visibility. Support keyboard focus, reduced motion, touch input, and instructions that do not rely on color alone.

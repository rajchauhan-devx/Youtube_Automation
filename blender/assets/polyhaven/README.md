# Riverbank assets for Blender

Four Poly Haven assets with 2K textures occupy 195.8 MB together. Keep each Blender file next to its textures folder. The [source manifest](sources.json) records the original asset URLs, per-file byte sizes and publisher checksums. The assets are distributed under [CC0](https://polyhaven.com/license).

| Asset | Use in an outdoor shot |
| --- | --- |
| [Boulder 01](https://polyhaven.com/a/boulder_01) | Break up the waterline with individual rocks. Rotate and partly bury them along the terrain. Use a lower-detail mesh for wide shots. |
| [River Small Rocks](https://polyhaven.com/a/river_small_rocks) | Blend the pebble surface into the exposed bank. The source covers approximately 2.9 m across. |
| [Grass Medium 01](https://polyhaven.com/a/grass_medium_01) | Instance several tuft shapes in irregular patches above the wet margin. |
| [Tree Small 02](https://polyhaven.com/a/tree_small_02) | Use the three-dimensional canopy where a moving camera reveals depth. Reserve flat foliage for distant views. |

In the bridge scenes, select **Scanned riverbank** in the Outliner to find the rock, tuft and tree instances. The pebble texture is blended into the **Woodland soil** material. The scenes link their source models to this folder so edits and renders can travel with the project.

The project also includes `riverbank-wide.blend` (about 6.5 MB). It contains lower-detail derivatives of Boulder 01 and Tree Small 02 with materials linked to the original asset files. The bridge wide shots use these shared meshes to reduce rendering cost.

# When the scheduled run wakes up

Review new ratings and changes since the last release. When training has both positive and negative examples and the training set has changed, choose train_release. Otherwise wait and explain what evidence is missing. Changing only the validation set means re-score, no refit. Choose train_release when the owner explicitly requests it and both classes are present.

The training tool freezes one manifest, fits a balanced readout of the current network and, when eligible public PCM exists for both classes, trains a separate single-word neural detector in the trainer container. Use standard augmentation unless corrective examples are very sparse, when light training is appropriate. Validation is for comparisons only. Never train on validation or test, or try to move, reconstruct or relabel test examples to boost a score.

Publish every successful fit with its weights, recipe, input references permitted for public use, parent and checksum. Treat it as an experiment. Never replace the live detector, promote a release or change a device. If evidence is too thin, say so. Judge progress on the same validation cohort. Check both false wakes and misses.

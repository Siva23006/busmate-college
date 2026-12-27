import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:google_mlkit_face_detection/google_mlkit_face_detection.dart';

/// Answer of the face check on the duty photo.
class FaceResult {
  const FaceResult.ok()
      : state = FaceState.ok,
        message = 'Face is clear';
  const FaceResult.retake(this.message) : state = FaceState.retake;

  /// The phone could not run the check (never blocks the duty, the depot looks at the photo).
  const FaceResult.notChecked()
      : state = FaceState.notChecked,
        message = 'Photo saved. The depot will check it.';

  final FaceState state;
  final String message;
}

enum FaceState { ok, retake, notChecked }

/// One face found in the photo, in photo pixels.
class FaceLook {
  const FaceLook({required this.box, this.turn, this.tilt, this.nod, this.leftEye, this.rightEye});
  final ui.Rect box;
  final double? turn; // left / right, degrees
  final double? tilt; // ear to shoulder
  final double? nod; // up / down
  final double? leftEye; // 0 closed .. 1 open
  final double? rightEye;
}

/// Looks for one clear face in the duty photo, on the phone itself (works without internet).
/// It checks that a face is captured well. It does not decide who the person is.
class FaceCheck {
  static Future<FaceResult> check(String path, Uint8List bytes) async {
    FaceDetector? detector;
    try {
      detector = FaceDetector(
        options: FaceDetectorOptions(enableClassification: true, performanceMode: FaceDetectorMode.accurate, minFaceSize: 0.1),
      );
      final faces = await detector.processImage(InputImage.fromFile(File(path))).timeout(const Duration(seconds: 12));
      final codec = await ui.instantiateImageCodec(bytes);
      final image = (await codec.getNextFrame()).image;
      final size = ui.Size(image.width.toDouble(), image.height.toDouble());
      final looks = [
        for (final f in faces)
          FaceLook(
            box: f.boundingBox,
            turn: f.headEulerAngleY,
            tilt: f.headEulerAngleZ,
            nod: f.headEulerAngleX,
            leftEye: f.leftEyeOpenProbability,
            rightEye: f.rightEyeOpenProbability,
          ),
      ];
      var result = judge(looks, size);
      if (result.state == FaceState.ok) {
        final rgba = await image.toByteData(format: ui.ImageByteFormat.rawRgba);
        final main = mainFace(looks);
        if (rgba != null && main != null) result = judgeLight(rgba, image.width, image.height, main.box);
      }
      image.dispose();
      codec.dispose();
      return result;
    } catch (_) {
      return const FaceResult.notChecked();
    } finally {
      detector?.close().catchError((_) {});
    }
  }

  static FaceLook? mainFace(List<FaceLook> faces) =>
      faces.isEmpty ? null : faces.reduce((a, b) => b.box.width * b.box.height > a.box.width * a.box.height ? b : a);

  /// Rules for a good duty photo.
  static FaceResult judge(List<FaceLook> faces, ui.Size photo) {
    final f = mainFace(faces);
    if (f == null) return const FaceResult.retake('No face found. Hold the phone in front of your face.');
    // Someone small in the background is fine, a second person beside you is not.
    if (faces.any((o) => !identical(o, f) && o.box.width > f.box.width * 0.6)) {
      return const FaceResult.retake('More than one face. Only you should be in the photo.');
    }
    if (f.box.width < photo.width * 0.24) return const FaceResult.retake('Face is too far. Bring the phone closer.');
    final seen = f.box.intersect(ui.Offset.zero & photo);
    if (seen.width <= 0 || seen.height <= 0 || seen.width * seen.height < f.box.width * f.box.height * 0.88) {
      return const FaceResult.retake('Face is cut off. Keep your whole face in the photo.');
    }
    if ((f.turn ?? 0).abs() > 25 || (f.tilt ?? 0).abs() > 25 || (f.nod ?? 0).abs() > 28) {
      return const FaceResult.retake('Look straight at the phone.');
    }
    if ((f.leftEye ?? 1) < 0.25 && (f.rightEye ?? 1) < 0.25) {
      return const FaceResult.retake('Eyes are not seen. Open your eyes and remove dark glasses.');
    }
    return const FaceResult.ok();
  }

  /// Too dark, too bright or shaken, measured on the face only.
  static FaceResult judgeLight(ByteData rgba, int width, int height, ui.Rect box) {
    final l = box.left.clamp(1, width - 2).toInt(), r = box.right.clamp(1, width - 2).toInt();
    final t = box.top.clamp(1, height - 2).toInt(), b = box.bottom.clamp(1, height - 2).toInt();
    if (r - l < 8 || b - t < 8) return const FaceResult.ok();
    double lum(int x, int y) {
      final i = (y * width + x) * 4;
      return rgba.getUint8(i) * 0.299 + rgba.getUint8(i + 1) * 0.587 + rgba.getUint8(i + 2) * 0.114;
    }

    final step = math.max(1, (r - l) ~/ 120);
    var n = 0;
    var sum = 0.0, lapSum = 0.0, lapSq = 0.0;
    for (var y = t; y < b; y += step) {
      for (var x = l; x < r; x += step) {
        final c = lum(x, y);
        final lap = lum(x - 1, y) + lum(x + 1, y) + lum(x, y - 1) + lum(x, y + 1) - 4 * c;
        sum += c;
        lapSum += lap;
        lapSq += lap * lap;
        n++;
      }
    }
    final mean = sum / n;
    final sharp = lapSq / n - (lapSum / n) * (lapSum / n);
    if (mean < 32) return const FaceResult.retake('Too dark. Turn on the light or face a window.');
    if (mean > 240) return const FaceResult.retake('Too bright. Turn away from the light.');
    if (sharp < 8) return const FaceResult.retake('Photo is shaken. Hold the phone still.');
    return const FaceResult.ok();
  }
}

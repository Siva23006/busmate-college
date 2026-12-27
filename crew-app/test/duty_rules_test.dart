import 'dart:typed_data';
import 'dart:ui';

import 'package:busmate_driver/models/today.dart';
import 'package:busmate_driver/services/face_check.dart';
import 'package:busmate_driver/services/location_alarm.dart';
import 'package:busmate_driver/widgets/today_card.dart';
import 'package:flutter_test/flutter_test.dart';

FaceLook face(double x, double y, double s, {double turn = 0, double tilt = 0, double nod = 0, double eye = 0.9}) =>
    FaceLook(box: Rect.fromLTWH(x, y, s, s), turn: turn, tilt: tilt, nod: nod, leftEye: eye, rightEye: eye);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const photo = Size(480, 640);
  FaceState judge(List<FaceLook> f) => FaceCheck.judge(f, photo).state;

  test('duty photo: only one clear, near, straight face passes', () {
    expect(judge([face(120, 180, 230)]), FaceState.ok);
    expect(judge([face(120, 180, 230), face(10, 40, 40)]), FaceState.ok); // someone far behind
    expect(judge([]), FaceState.retake);
    expect(judge([face(20, 180, 200), face(250, 180, 190)]), FaceState.retake);
    expect(judge([face(200, 200, 90)]), FaceState.retake);
    expect(judge([face(-80, 180, 230)]), FaceState.retake);
    expect(judge([face(120, 180, 230, turn: 40)]), FaceState.retake);
    expect(judge([face(120, 180, 230, tilt: -35)]), FaceState.retake);
    expect(judge([face(120, 180, 230, nod: 35)]), FaceState.retake);
    expect(judge([face(120, 180, 230, eye: 0.05)]), FaceState.retake);
    expect(judge([FaceLook(box: const Rect.fromLTWH(120, 180, 230, 230))]), FaceState.ok); // no angles given
  });

  test('duty photo: dark, bright and shaken faces are refused', () {
    ByteData img(int Function(int x, int y) f) {
      final d = ByteData(100 * 100 * 4);
      for (var y = 0; y < 100; y++) {
        for (var x = 0; x < 100; x++) {
          for (var k = 0; k < 3; k++) {
            d.setUint8((y * 100 + x) * 4 + k, f(x, y));
          }
        }
      }
      return d;
    }

    const box = Rect.fromLTWH(10, 10, 80, 80);
    FaceState s(int Function(int, int) f) => FaceCheck.judgeLight(img(f), 100, 100, box).state;
    expect(s((x, y) => (x ~/ 3 + y ~/ 3).isEven ? 90 : 150), FaceState.ok);
    expect(s((x, y) => 12), FaceState.retake);
    expect(s((x, y) => 250), FaceState.retake);
    expect(s((x, y) => 100 + x ~/ 4), FaceState.retake);
  });

  test('location alarm rings at 5 min, again at 10 min, and stops when Location is on', () async {
    final a = LocationAlarm();
    final t = DateTime(2026, 1, 1, 9);
    DateTime m(num min) => t.add(Duration(seconds: (min * 60).round()));
    expect(await a.tick(false, at: m(0)), null);
    expect(await a.tick(false, at: m(4.9)), null);
    expect(await a.tick(false, at: m(5)), 5);
    expect(await a.tick(false, at: m(5.2)), null);
    expect(await a.tick(false, at: m(10)), 10);
    expect(await a.tick(true, at: m(11)), null);
    expect(await a.tick(false, at: m(12)), null); // a new 5 minutes starts
    expect(await a.tick(false, at: m(16)), null);
    expect(await a.tick(false, at: m(17)), 5);
  });

  test("today's plan: odd answers never crash, times read well", () {
    expect(TodayPlan.fromJson({'bus': null, 'trips': null}).trips, isEmpty);
    final now = DateTime(2026, 1, 1, 9);
    expect(leavesText(now.add(const Duration(minutes: 35)), now: now), 'Leaves in 35 min');
    expect(leavesText(now.subtract(const Duration(minutes: 4)), now: now), 'Late by 4 min');
    expect(leavesText(now, now: now), 'Leaves now');
  });
}

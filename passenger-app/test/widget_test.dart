// Replaces the default counter test created by `flutter create`.
import 'package:busmate_student/models/models.dart';
import 'package:busmate_student/utils/format.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('parses a bus:location event with ETA', () {
    final loc = LiveLocation.fromEvent({
      'busId': 1, 'tripId': 9, 'latitude': 13.1, 'longitude': 80.2, 'speed': 10, 'speedKmh': 36,
      'heading': 90, 'timestamp': '2026-10-07T08:00:00.000Z', 'isSimulation': true, 'source': 'CREW',
    });
    expect(loc.speedKmh, 36);
    expect(loc.isSimulation, true);
    expect(loc.source, 'CREW');
    final eta = Eta.fromJson({
      'stops': [
        {'stopId': 1, 'stopName': 'A', 'stopOrder': 1, 'passed': true},
        {'stopId': 2, 'stopName': 'B', 'stopOrder': 2, 'passed': false, 'remainingMeters': 900, 'etaSeconds': 480, 'expectedAt': '2026-10-07T08:08:00.000Z'},
      ],
      'nextStop': {'stopId': 2, 'stopName': 'B', 'stopOrder': 2, 'passed': false, 'etaSeconds': 480},
      'estimated': true,
      'staleSeconds': 120,
    })!;
    expect(eta.forStop(2)!.etaSeconds, 480);
    expect(eta.estimated, true);
    expect(etaText(480), '8 min');
  });

  test('parses a watch with alert_km as text and a live bus', () {
    final w = Watch.fromJson({
      'id': 3, 'bus_id': 3, 'bus_number': 'TN 23 N 0157', 'mode': 'ONBOARD', 'alert_minutes': 15, 'alert_km': '3.0',
      'boarding_stop_id': 11, 'destination_stop_id': 17, 'destination_stop_name': 'Vellore',
      'bus': {
        'id': 3, 'busNumber': 'TN 23 N 0157', 'running': true, 'direction': 'UP',
        'position': {'latitude': 13.06, 'longitude': 80.17, 'speedKmh': 43, 'at': '2026-12-11T11:05:44.591Z', 'source': 'CREW'},
        'crowd': {'onboard': 4, 'level': 'LOW', 'levelText': 'Seats available'},
      },
    });
    expect(w.onboard, true);
    expect(w.alertKm, 3.0);
    expect(w.bus!.position!.speedKmh, 43);
    expect(w.bus!.crowd!.levelText, 'Seats available');
  });

  test('route stops reverse for DOWN', () {
    final r = RouteInfo.fromJson({
      'id': 2, 'route_name': 'X', 'route_number': '157',
      'stops': [
        {'id': 10, 'stop_name': 'A', 'stop_order': 1, 'latitude': 1, 'longitude': 1},
        {'id': 11, 'stop_name': 'B', 'stop_order': 2, 'latitude': 2, 'longitude': 2},
      ],
      'path': [[1, 1], [2, 2], '...2508 points'],
    });
    expect(r.stopsFor(dirDown).first.name, 'B');
    expect(r.stopsFor(dirDown).first.order, 1);
    expect(r.path!.length, 2);
  });
}

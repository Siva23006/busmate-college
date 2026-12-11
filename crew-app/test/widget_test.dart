// Replaces the default counter test created by `flutter create`.
import 'package:busmate_driver/models/models.dart';
import 'package:busmate_driver/theme/app_theme.dart';
import 'package:busmate_driver/utils/accuracy.dart';
import 'package:busmate_driver/utils/format.dart';
import 'package:busmate_driver/widgets/common.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('GPS accuracy bands follow the spec', () {
    expect(accuracyLevel(8), AccuracyLevel.excellent);
    expect(accuracyLevel(25), AccuracyLevel.good);
    expect(accuracyLevel(42), AccuracyLevel.fair);
    expect(accuracyLevel(150), AccuracyLevel.poor);
    expect(accuracyLabel(8), '±8 m · Excellent');
  });

  test('formatting', () {
    expect(durationText(const Duration(minutes: 5, seconds: 7)), '05:07');
    expect(distanceText(1530), '1.5 km');
  });

  test('direction: DOWN visits the stops in reverse', () {
    final route = RouteInfo.fromJson({
      'id': 1,
      'route_name': 'Redhills - Broadway',
      'route_number': '57',
      'start_location': 'Redhills',
      'destination': 'Broadway',
      'path': [
        [13.0, 80.0],
        [13.1, 80.1],
        '...2 points',
      ],
      'stops': [
        {'id': 2, 'stop_name': 'Broadway', 'stop_order': 2, 'latitude': 13.1, 'longitude': 80.1},
        {'id': 1, 'stop_name': 'Redhills', 'stop_order': 1, 'latitude': 13.0, 'longitude': 80.0},
      ],
    });
    expect(route.stopsFor(dirUp).map((s) => s.name), ['Redhills', 'Broadway']);
    expect(route.stopsFor(dirDown).map((s) => s.name), ['Broadway', 'Redhills']);
    expect(route.startFor(dirDown), 'Broadway');
    expect(route.destinationFor(dirDown), 'Redhills');
    expect(route.path!.length, 2);
    expect(route.title, '57 · Redhills - Broadway');
    expect(Trip.fromJson({'id': 1, 'bus_id': 1, 'direction': 'DOWN', 'stops_reached': 3}).direction, dirDown);
  });

  test('crowd and tickets parse the server samples', () {
    final c = Crowd.fromJson({'onboard': 4, 'seats': 52, 'capacity': 70, 'level': 'LOW', 'levelText': 'Seats available', 'peak': 4});
    expect(c.label, 'Seats available');
    expect(c.withLive(onboard: 6, level: 'LOW').peak, 6);
    final k = TicketRecord.fromJson({'id': 18, 'client_id': 'D2-1', 'passengers': 2, 'ticket_type': 'REGULAR', 'fare': '90.00'});
    expect(k.fare, 90);
    final u = AppUser.fromJson({
      'id': 3,
      'name': 'Ravi',
      'role': 'DRIVER',
      'crew': {'staffId': 'DEMO-CON-01', 'crewRole': 'CONDUCTOR', 'depot': 'Depot'},
    });
    expect(u.isConductor, true);
    expect(u.staffId, 'DEMO-CON-01');
  });

  testWidgets('direction selector switches between UP and DOWN', (tester) async {
    var value = dirUp;
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.dark,
      home: Scaffold(
        body: StatefulBuilder(
          builder: (context, setState) => DirectionSelector(
            value: value,
            start: 'Redhills',
            destination: 'Broadway',
            onChanged: (d) => setState(() => value = d),
          ),
        ),
      ),
    ));
    expect(find.text('Redhills → Broadway'), findsOneWidget);
    expect(find.text('Broadway → Redhills'), findsOneWidget);
    await tester.tap(find.text('DOWN'));
    await tester.pumpAndSettle();
    expect(value, dirDown);
  });

  testWidgets('END DUTY needs a long press: a tap does nothing, holding confirms', (tester) async {
    var confirmed = 0;
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.dark,
      home: Scaffold(body: Center(child: HoldButton(label: 'HOLD TO END DUTY', icon: Icons.stop_rounded, onConfirmed: () => confirmed++))),
    ));
    await tester.tap(find.text('HOLD TO END DUTY'));
    await tester.pumpAndSettle();
    expect(confirmed, 0);

    final gesture = await tester.startGesture(tester.getCenter(find.text('HOLD TO END DUTY')));
    await tester.pump(const Duration(milliseconds: 200)); // press registered, fill starts
    await tester.pump(const Duration(milliseconds: 600));
    expect(confirmed, 0); // not held long enough yet
    await tester.pump(const Duration(milliseconds: 900));
    await gesture.up();
    await tester.pumpAndSettle();
    expect(confirmed, 1);
  });
}

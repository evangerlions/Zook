import 'package:flutter/material.dart';
import 'package:marionette_flutter/marionette_flutter.dart';

import 'dashboard.dart';
import 'monitor_model.dart';

void main() {
  if (const bool.fromEnvironment('MARIONETTE_ENABLED')) {
    MarionetteBinding.ensureInitialized();
  }
  runApp(MonitorApp(model: MonitorModel(MonitorApi())));
}

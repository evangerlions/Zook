import 'dart:convert';

import 'package:flutter/material.dart';

import 'monitor_model.dart';

Document object(Object? value) =>
    value is Map ? value.cast<String, Object?>() : const {};

String sampleTime(Object? value) => value is int
    ? '${DateTime.fromMillisecondsSinceEpoch(value).toLocal()}'.split('.').first
    : 'Waiting for first check';

const labels = {
  'process': 'HTTP health',
  'appConfig': 'Public app config',
  'sql': 'PostgreSQL',
  'feedback': 'Feedback',
  'llm': 'LLM calls',
};

class ChecksPanel extends StatelessWidget {
  const ChecksPanel({required this.data, super.key});

  final Document data;

  @override
  Widget build(BuildContext context) {
    final checks = object(data['checks']);
    final signals = object(data['signals']);
    return LayoutBuilder(
      builder: (context, size) {
        final columns = size.maxWidth >= 780
            ? 3
            : size.maxWidth >= 480
            ? 2
            : 1;
        final width = (size.maxWidth - (columns - 1) * 12) / columns;
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final entry in labels.entries)
              SizedBox(
                width: width,
                child: _CheckCard(
                  key: Key('check-${entry.key}'),
                  name: entry.key,
                  label: entry.value,
                  data: object(checks[entry.key]),
                  degraded:
                      signals[entry.key] == 'down' ||
                      (entry.key == 'llm' && signals['moderation'] == 'down'),
                ),
              ),
          ],
        );
      },
    );
  }
}

class _CheckCard extends StatelessWidget {
  const _CheckCard({
    required this.name,
    required this.label,
    required this.data,
    required this.degraded,
    super.key,
  });

  final String name;
  final String label;
  final Document data;
  final bool degraded;

  @override
  Widget build(BuildContext context) {
    final raw = data['status'] as String? ?? 'waiting';
    final status = raw == 'ok' && degraded ? 'degraded' : raw;
    final color = switch (status) {
      'ok' => const Color(0xff18634a),
      'down' || 'degraded' => const Color(0xffa12624),
      _ => const Color(0xff725221),
    };
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(label, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 6),
            Text(
              status.toUpperCase(),
              style: TextStyle(color: color, fontWeight: FontWeight.bold),
            ),
            if (_details().isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final line in _details()) Text(line),
            ],
          ],
        ),
      ),
    );
  }

  List<String> _details() {
    final value = object(data['data']);
    if (name == 'sql' && value.isNotEmpty) {
      final pool = object(value['pool']);
      final blockers = object(value['blockers']);
      return [
        '${pool['idle']} idle / ${pool['total']} connections · ${pool['waiting']} waiting',
        'Pool checkout ${pool['checkoutMs']} ms',
        if (blockers.isNotEmpty)
          '${blockers['blockedSessions']} blocked · oldest idle transaction ${blockers['oldestIdleTransactionMs']} ms',
      ];
    }
    if (name == 'feedback' && value.isNotEmpty) {
      return [
        '${value['pendingReplies']} awaiting reply',
        if (value['oldestPendingAt'] case final String oldest)
          'Oldest activity ${sampleTime(DateTime.tryParse(oldest)?.millisecondsSinceEpoch)}',
      ];
    }
    if (name == 'llm' && value.isNotEmpty) {
      return [
        for (final entry in {
          'business': 'Business',
          'moderation': 'Moderation',
        }.entries)
          _counts(
            entry.value,
            object(value[entry.key]),
            value['windowMinutes'],
          ),
      ];
    }
    return [
      if (data['httpStatus'] != null)
        'HTTP ${data['httpStatus']} · ${data['ms']} ms',
      if (data['reason'] != null)
        (data['reason'] as String).replaceAll('_', ' '),
    ];
  }

  String _counts(String label, Document counts, Object? minutes) =>
      "$label · ${counts['success']} OK · ${counts['failure']} failed · ${counts['timeout']} timed out · ${counts['cancelled']} cancelled / ${minutes}m";
}

class AutomationPanel extends StatelessWidget {
  const AutomationPanel({required this.data, super.key});

  final Document data;

  @override
  Widget build(BuildContext context) {
    final automation = object(data['automation']);
    const names = {
      'ops': 'Operations API',
      'lark': 'Lark',
      'email': 'Email',
      'codex': 'Codex',
      'emergency': 'Emergency publishing',
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Automation', style: Theme.of(context).textTheme.titleLarge),
        Wrap(
          spacing: 10,
          children: [
            for (final entry in names.entries)
              Chip(
                label: Text(
                  '${entry.value} · ${automation[entry.key] == true ? 'Enabled' : 'Not configured'}',
                ),
              ),
          ],
        ),
      ],
    );
  }
}

class IncidentsPanel extends StatelessWidget {
  const IncidentsPanel({required this.data, required this.onOpen, super.key});

  final Document data;
  final ValueChanged<String> onOpen;

  @override
  Widget build(BuildContext context) {
    final items = (data['incidents'] as List? ?? []).map(object);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text('Recent incidents', style: Theme.of(context).textTheme.titleLarge),
        if (items.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 12),
            child: Text('No incidents recorded', key: Key('empty-incidents')),
          ),
        for (final item in items)
          Card(
            child: ListTile(
              key: ValueKey('incident-${item['id']}'),
              title: Text("${item['signal']} · ${item['state']}"),
              subtitle: Text(
                "${sampleTime(item['openedAt'])} · ${item['investigation']}",
              ),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => onOpen(item['id'] as String),
            ),
          ),
      ],
    );
  }
}

class IncidentDialog extends StatelessWidget {
  const IncidentDialog({required this.result, super.key});

  final Future<Document> result;

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Incident details', key: Key('incident-details')),
    content: SizedBox(
      width: 540,
      child: FutureBuilder<Document>(
        future: result,
        builder: (context, snapshot) {
          if (snapshot.hasError) return const Text('Could not load incident');
          if (!snapshot.hasData) return const LinearProgressIndicator();
          final item = snapshot.requireData;
          return SingleChildScrollView(
            child: SelectableText(
              "${item['id']}\n${item['severity']} · ${item['state']}\n\n"
              "${const JsonEncoder.withIndent('  ').convert(item['context'])}",
            ),
          );
        },
      ),
    ),
    actions: [
      TextButton(
        key: const Key('close-incident'),
        onPressed: () => Navigator.of(context).pop(),
        child: const Text('Close'),
      ),
    ],
  );
}

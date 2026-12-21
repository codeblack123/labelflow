"""
Cek statis: pastikan tidak ada nama yang berpotensi NameError di blok
rekonsiliasi qty pada kedua endpoint proses.

Pendekatan: pakai symtable untuk setiap fungsi, kumpulkan simbol yang
di-resolve sebagai GLOBAL (bukan lokal, bukan parameter, bukan free var),
lalu pastikan nama itu benar-benar ada di namespace modul.

Jalankan: python scratch/check_recon_scope.py
"""

import ast
import builtins
import symtable
import sys

TARGETS = ("process_labels", "process_labels_with_stats")
PATH = "main.py"


def module_level_names(tree):
    names = set(dir(builtins))
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, ast.Assign):
            for t in node.targets:
                for n in ast.walk(t):
                    if isinstance(n, ast.Name):
                        names.add(n.id)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            names.add(node.target.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                names.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.Try):
            for sub in ast.walk(node):
                if isinstance(sub, (ast.Import, ast.ImportFrom)):
                    for alias in sub.names:
                        names.add(alias.asname or alias.name.split(".")[0])
                elif isinstance(sub, ast.Assign):
                    for t in sub.targets:
                        for n in ast.walk(t):
                            if isinstance(n, ast.Name):
                                names.add(n.id)
    return names


def find_table(table, name):
    if table.get_name() == name:
        return table
    for child in table.get_children():
        found = find_table(child, name)
        if found is not None:
            return found
    return None


def main():
    src = open(PATH, encoding="utf-8").read()
    tree = ast.parse(src)
    top = symtable.symtable(src, PATH, "exec")
    known = module_level_names(tree)

    failures = 0
    for target in TARGETS:
        table = find_table(top, target)
        if table is None:
            print(f"[FAIL] fungsi {target} tidak ditemukan")
            failures += 1
            continue

        unresolved = []
        for sym in table.get_symbols():
            name = sym.get_name()
            if sym.is_parameter() or sym.is_local() or sym.is_free():
                continue
            if sym.is_global() and name not in known:
                unresolved.append(name)

        if unresolved:
            print(f"[FAIL] {target}: nama global tak terdefinisi -> {sorted(set(unresolved))}")
            failures += 1
        else:
            print(f"[PASS] {target}: semua nama global terdefinisi")

    # Cek khusus: blok rekonsiliasi tidak boleh memakai clean_gid
    for target in TARGETS:
        table = find_table(top, target)
        if table is None:
            continue
        names = {s.get_name() for s in table.get_symbols()}
        if "clean_gid" in names:
            print(f"[WARN] {target}: masih mereferensikan clean_gid (kondisional)")

    print("-" * 60)
    if failures:
        print(f"GAGAL: {failures} masalah")
        return 1
    print("SCOPE OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())

//! Lê uma fatura em PDF e mostra o resumo que o bot responderia. Uso: leitor fatura.pdf
use nucleo::{dinheiro::formatar, fatura};
use std::{env, fs, process::ExitCode, time::Instant};

fn main() -> ExitCode {
    let Some(arquivo) = env::args().nth(1) else {
        eprintln!("uso: leitor <fatura.pdf>");
        return ExitCode::from(2);
    };
    let inicio = Instant::now();
    let texto = match fs::read(&arquivo).map_err(|e| e.to_string()).and_then(|b| {
        pdf_extract::extract_text_from_mem(&b).map_err(|e| e.to_string())
    }) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("não foi possível ler o PDF: {e}");
            return ExitCode::FAILURE;
        }
    };
    let f = fatura::mercado_pago(&texto);
    println!("vencimento {}", f.vencimento.as_deref().unwrap_or("?"));
    println!("total {}", f.total.map_or("?".into(), formatar));
    for i in &f.itens {
        let parcela = i.parcela.map_or(String::new(), |(a, b)| format!(" ({a}/{b})"));
        println!("{} | {}{} | {} | final {}", i.data, i.descricao, parcela, formatar(i.valor), i.cartao.as_deref().unwrap_or("?"));
    }
    println!("confere {}", f.confere());
    eprintln!("tempo {:?}", inicio.elapsed());
    if f.itens.is_empty() { ExitCode::FAILURE } else { ExitCode::SUCCESS }
}
